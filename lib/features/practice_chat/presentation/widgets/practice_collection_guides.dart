// onboarding 落地圖鑑的新手引導畫面（規格 v2.1 第 09、14 幕）。
//
// 09：guide=1 進圖鑑，Sydney 指向真的翻牌鈕。14：這次引導的第一筆成功抽卡收卡之後，Sydney 指著
// 那張新卡、請使用者點卡進入練習。兩幕共用 [CollectionGuideSpotlight]：整頁壓暗、真元件留在洞裡，
// 點擊只在洞外攔。何時顯示、點了之後做什麼由圖鑑頁決定；這裡只管畫與攔點擊。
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

/// 讀屏的關閉提示：讀屏在對話框上點兩下或用關閉手勢收起引導（讀屏碰不到背景）。手指點
/// 對話框、尾巴或 Sydney 不做事，點暗掉的空白處才收起（PR #244 確認）。
const String kCollectionGuideDismissHint = '點兩下關閉說明';

/// 一般寬度人物高約 220（規格 v2.1 §4.1）；小螢幕、大字先縮人物，再小就不畫人物、保留對話框。
const double _kFigureMaxHeight = 220;
const double _kFigureMinHeight = 96;

/// 安全區內左右與底部留約 16。
const double _kEdge = 16;
const double _kTailDepth = 10;
const double _kTailWidth = 20;

/// 洞的圓角跟翻牌鈕、圖鑑卡一樣是 18；09 的細框在洞外 4（圓角 22），14 的框貼著卡緣。
const double _kHoleRadius = 18;
const double _kRingGap = 4;

/// 對話框的內距。
const double _kBubblePadding = 16;

/// 14：對話框和卡片之間留的距離（含尾巴）。
const double _kCardGap = 16;

/// 14：人物和對話框之間留的距離。
const double _kFigureGap = 8;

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

/// [span] 排成一行要多寬（字級跟著系統設定）。
double _lineWidth(BuildContext context, InlineSpan span) {
  final painter = TextPainter(
    text: span,
    textDirection: Directionality.of(context),
    textScaler: MediaQuery.textScalerOf(context),
    locale: Localizations.maybeLocaleOf(context),
  )..layout();
  final width = painter.width;
  painter.dispose();
  return width;
}

/// 新手引導的聚光層：整頁壓暗，[targetKey] 那個真元件留在洞裡保持原亮度、外面加一圈細框。
///
/// 點擊：洞外四塊攔截區只收起引導（[onDismiss]），不穿透到票券、動態、篩選或卡片；洞裡什麼都
/// 不放，點擊照原樣落到底下的真元件——只畫透明洞不會讓手勢穿過，所以攔截區只鋪在洞外（規格
/// v2.1 §4.2）。細框是畫上去的，點到等於點背景；對話框、尾巴與 Sydney 吃掉點擊、不做事
/// （PR #244 確認：只有點暗掉的空白處才收起）。
///
/// 洞的位置是量出來的：每次重建、捲動之後，在那一幀結束時量一次真元件（轉成本層座標），位置
/// 沒變就不重建，不持續要求重繪。真元件量不到、或不是整個落在 [viewportKey] 的可見範圍裡（捲到
/// 標題列底下、轉向後放不下），或說明排不進不蓋它的位置（[calloutFits]）：[holdWithoutTarget]
/// 為 true 就整面攔住，不拿猜的座標放行；false 就整層先收起、不擋操作，等它重新完整出現、排得下
/// 再對齊，並用 [onTargetChanged] 通知。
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
    this.calloutFits,
    this.ringGap = _kRingGap,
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

  /// 量到洞之後再問一次：說明排得進不蓋到真元件的位置嗎（[target] 是洞、[size] 是本層大小，
  /// 都是本層座標）。回 false 就當成這一次量不到，照 [holdWithoutTarget] 處理。null＝不問。
  final bool Function(BuildContext context, Rect target, Size size)?
      calloutFits;

  /// 細框離洞多遠（0＝貼著真元件的邊）。
  final double ringGap;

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

  /// 在這一幀結束時量一次（同一幀只排一次），量完再搭下一幀：底下的區塊自己變高變矮、卡片
  /// 跟著移動時也對得上。只搭本來就會畫的幀，不另外要求重繪，畫面靜止時什麼都不做。
  void _scheduleMeasure() {
    if (_measureScheduled) return;
    _measureScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _measureScheduled = false;
      if (!mounted) return;
      _scheduleMeasure();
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
    final fits = widget.calloutFits;
    if (fits != null && !fits(context, rect, self.size)) return null;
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
              ringGap: widget.ringGap,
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

/// 壓暗整頁、洞裡保持原亮度，洞外 [ringGap] 畫一圈約 2 的細框。
class _SpotlightPainter extends CustomPainter {
  _SpotlightPainter({
    required this.target,
    required this.dimAlpha,
    required this.ringColor,
    required this.ringGap,
  });

  final Rect? target;
  final double dimAlpha;
  final Color ringColor;
  final double ringGap;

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
        target.inflate(ringGap),
        Radius.circular(_kHoleRadius + ringGap),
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
      oldDelegate.ringColor != ringColor ||
      oldDelegate.ringGap != ringGap;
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

/// 14：抽到新卡、收卡退場之後，Sydney 指著那張卡請使用者點進去練習（規格 v2.1 §5.1）。
///
/// 卡在左欄，Sydney 和對話框放右邊；卡在右欄就放左邊（人物不鏡射）。旁邊放不下改放卡片下方或
/// 上方，不蓋卡面、臉和名字。卡片本身留在洞裡保持原亮度、貼邊一圈橘框，其他地方輕壓暗；點卡照
/// 原樣進練習，點其他地方只收起提示。卡片捲走、被篩掉、轉向後放不下時整層先收起，重新完整出現
/// 再對齊（[onTargetChanged]）。對話框旁邊、上下都排不進、只能蓋到卡片時（字很大、視窗很矮）也
/// 一樣先收起、不擋操作，排得下再出現（Eric 審 #244 的 P3）。
class CollectionCardGuideOverlay extends StatelessWidget {
  const CollectionCardGuideOverlay({
    super.key,
    required this.displayName,
    required this.targetKey,
    required this.viewportKey,
    required this.scrollController,
    required this.onDismiss,
    this.onTargetChanged,
  });

  /// 這次抽到那一位的顯示名稱。
  final String displayName;
  final GlobalKey targetKey;
  final GlobalKey viewportKey;
  final ScrollController scrollController;
  final VoidCallback onDismiss;
  final ValueChanged<bool>? onTargetChanged;

  static const String fallbackLead = '點這張角色卡，';
  static const String action = '進入練習。';

  /// 常態第一句（名字前後各空一格，同規格與參考圖）。
  static String nameLead(String name) => '點 $name 的角色卡，';

  /// 讀屏念的整句：有名字就念名字（不受版面寬度影響），名字空白才念通用句。
  static String sentenceFor(String displayName) {
    final name = displayName.trim();
    return '${name.isEmpty ? fallbackLead : nameLead(name)}$action';
  }

  /// 參考寬 169（390 寬、卡在左欄時）；系統字級放大時跟著放寬。
  static const double bubbleWidth = 169;

  static const Key bubbleKey =
      ValueKey('collection-onboarding-card-guide-bubble');
  static const Key figureKey =
      ValueKey('collection-onboarding-card-guide-sydney');

  @override
  Widget build(BuildContext context) {
    return CollectionGuideSpotlight(
      targetKey: targetKey,
      viewportKey: viewportKey,
      scrollController: scrollController,
      dimAlpha: 0.35,
      ringColor: AppColors.ctaStart,
      ringGap: 0,
      holdWithoutTarget: false,
      onDismiss: onDismiss,
      onTargetChanged: onTargetChanged,
      calloutFits: (context, target, size) => _CardGuidePlan.resolve(
        context,
        target: target,
        size: size,
        displayName: displayName,
      ).fits,
      calloutBuilder: (context, target) {
        if (target == null) return const SizedBox.shrink();
        // 用提示層自己的大小排（[target] 也是這一層的座標），不拿整個螢幕的大小猜。
        return LayoutBuilder(
          builder: (context, constraints) =>
              _buildCallout(context, target, constraints.biggest),
        );
      },
    );
  }

  Widget _buildCallout(BuildContext context, Rect target, Size size) {
    final plan = _CardGuidePlan.resolve(
      context,
      target: target,
      size: size,
      displayName: displayName,
    );
    return _GuideEntrance(
      child: CustomMultiChildLayout(
        delegate: _CardGuideLayout(
          target: target,
          padding: MediaQuery.paddingOf(context),
          side: plan.side,
          bubbleWidth: plan.bubbleWidth,
        ),
        children: [
          LayoutId(
            id: _GuidePart.bubble,
            child: _GuideBubble(
              key: bubbleKey,
              semanticsLabel: sentenceFor(displayName),
              onDismiss: onDismiss,
              child: _CardGuideText(lead: plan.lead, name: plan.name),
            ),
          ),
          LayoutId(
            id: _GuidePart.tail,
            child: _GuideBubbleTail(direction: plan.side.tailDirection),
          ),
          LayoutId(
            id: _GuidePart.figure,
            child: const _SydneyFigure(key: figureKey),
          ),
        ],
      ),
    );
  }
}

/// 14 卡片照片角落的小箭頭：裝飾，不吃點擊（點在箭頭上等於點同一張卡）、不給讀屏。
class CollectionCardGuideArrow extends StatelessWidget {
  const CollectionCardGuideArrow({super.key});

  static const double size = 32;

  @override
  Widget build(BuildContext context) {
    return const IgnorePointer(
      child: ExcludeSemantics(
        child: SizedBox.square(
          dimension: size,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: AppColors.ctaStart,
              shape: BoxShape.circle,
            ),
            child: Icon(
              Icons.arrow_forward_rounded,
              size: 20,
              color: AppColors.brandInk,
            ),
          ),
        ),
      ),
    );
  }
}

/// 14 的說明放在卡片哪一邊；尾巴指回卡片。
enum _CalloutSide {
  right(AxisDirection.left),
  left(AxisDirection.right),
  below(AxisDirection.up),
  above(AxisDirection.down);

  const _CalloutSide(this.tailDirection);

  final AxisDirection tailDirection;
}

/// 14 這一次怎麼排：放哪一邊、第一句用哪個版本、對話框多寬。用真字型與系統字級量過才決定。
class _CardGuidePlan {
  const _CardGuidePlan({
    required this.side,
    required this.lead,
    required this.name,
    required this.bubbleWidth,
    required this.fits,
  });

  final _CalloutSide side;

  /// 第一句（「點 {名字} 的角色卡，」或「點這張角色卡，」）。
  final String lead;

  /// [lead] 裡要加深橘的名字；用通用句時是 null。
  final String? name;
  final double bubbleWidth;

  /// 對話框排得進不蓋卡片的位置：旁邊一定是；上下要那一邊放得下。false 時整層先收起。
  final bool fits;

  static _CardGuidePlan resolve(
    BuildContext context, {
    required Rect target,
    required Size size,
    required String displayName,
  }) {
    final padding = MediaQuery.paddingOf(context);
    final scale = math.max(1.0, MediaQuery.textScalerOf(context).scale(1));
    final base = DefaultTextStyle.of(context).style;
    final area = Rect.fromLTRB(
      padding.left + _kEdge,
      padding.top + _kEdge,
      size.width - padding.right - _kEdge,
      size.height - padding.bottom - _kEdge,
    );
    final name = displayName.trim();
    final leads = <({String lead, String? name})>[
      if (name.isNotEmpty)
        (lead: CollectionCardGuideOverlay.nameLead(name), name: name),
      (lead: CollectionCardGuideOverlay.fallbackLead, name: null),
    ];
    final actionWidth = _lineWidth(
      context,
      TextSpan(
        text: CollectionCardGuideOverlay.action,
        style: base.merge(_CardGuideText.actionStyle),
      ),
    );
    double leadWidth(({String lead, String? name}) option) => _lineWidth(
          context,
          TextSpan(
            style: base.merge(_CardGuideText.leadStyle),
            children: [_CardGuideText.leadSpan(option.lead, option.name)],
          ),
        );
    final preferred = CollectionCardGuideOverlay.bubbleWidth * scale;

    // 卡片旁邊那一欄：兩句都要各排成一行，對話框最寬到參考寬。
    final cardOnLeft = target.center.dx < size.width / 2;
    final sideWidth = cardOnLeft
        ? area.right - (target.right + _kCardGap)
        : (target.left - _kCardGap) - area.left;
    final sideBubble = math.min(preferred, sideWidth);
    final sideText = sideBubble - _kBubblePadding * 2;
    _CardGuidePlan? beside(({String lead, String? name}) option) {
      if (actionWidth > sideText || leadWidth(option) > sideText) return null;
      return _CardGuidePlan(
        side: cardOnLeft ? _CalloutSide.right : _CalloutSide.left,
        lead: option.lead,
        name: option.name,
        bubbleWidth: sideBubble,
        fits: true,
      );
    }

    // 卡片下方（下方不夠就上方）：對話框可以比參考寬，最寬到左右各留 16。
    final fullText = area.width - _kBubblePadding * 2;
    double lineHeight(TextStyle style) =>
        MediaQuery.textScalerOf(context).scale(style.fontSize!) *
        (style.height ?? 1.2);
    _CardGuidePlan stacked(({String lead, String? name}) option) {
      final lead = leadWidth(option);
      final bubbleWidth = math.min(
        area.width,
        math.max(preferred, math.max(lead, actionWidth) + _kBubblePadding * 2),
      );
      // 字的可用寬度至少算 1：安全區之後只剩 32 寬以下時不除以 0（Eric 審 #244 的 P3）。
      final textWidth = math.max(1.0, bubbleWidth - _kBubblePadding * 2);
      final bubbleHeight = _kBubblePadding * 2 +
          lineHeight(_CardGuideText.leadStyle) * (lead / textWidth).ceil() +
          lineHeight(_CardGuideText.actionStyle);
      final fitsBelow = target.bottom + _kCardGap + bubbleHeight <= area.bottom;
      final fitsAbove = target.top - _kCardGap - bubbleHeight >= area.top;
      return _CardGuidePlan(
        side: fitsBelow ? _CalloutSide.below : _CalloutSide.above,
        lead: option.lead,
        name: option.name,
        bubbleWidth: bubbleWidth,
        fits: fitsBelow || fitsAbove,
      );
    }

    // 有名字的那句是常態：先找排得下它、又不蓋卡片的位置（旁邊 → 下方／上方），哪裡都排不下才
    // 換通用句（通用句比較短，旁邊可能排得下）。
    for (final option in leads) {
      final plan = beside(option) ??
          (leadWidth(option) <= fullText && actionWidth <= fullText
              ? stacked(option)
              : null);
      if (plan != null && plan.fits) return plan;
    }
    // 兩句都排不進不蓋卡片的位置（極窄、字級極大或視窗很矮）：放下方／上方，讓通用句自己換行；
    // 上下也放不下就是 fits false，整層先收起。
    return stacked(leads.last);
  }
}

/// 14 的對話框文字：一個 [Text.rich]。第一句約 15、名字加深橘；動作「進入練習。」約 19。
class _CardGuideText extends StatelessWidget {
  const _CardGuideText({required this.lead, required this.name});

  final String lead;
  final String? name;

  static final TextStyle leadStyle = AppTypography.titleSmall.copyWith(
    color: AppColors.brandInk,
    fontWeight: FontWeight.w700,
    height: 1.4,
  );

  static final TextStyle actionStyle = AppTypography.titleLarge.copyWith(
    color: AppColors.brandInk,
    fontWeight: FontWeight.w900,
    height: 1.3,
  );

  /// 第一句；[name] 不是 null 時那一段加深橘。
  static InlineSpan leadSpan(String lead, String? name) {
    final at = name == null ? -1 : lead.indexOf(name);
    if (name == null || at < 0) return TextSpan(text: lead);
    return TextSpan(
      children: [
        TextSpan(text: lead.substring(0, at)),
        TextSpan(
          text: name,
          style: TextStyle(
            color: kCollectionGuideAccentInk,
            fontWeight: FontWeight.w800,
          ),
        ),
        TextSpan(text: lead.substring(at + name.length)),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Text.rich(
      TextSpan(
        style: leadStyle,
        children: [
          leadSpan(lead, name),
          const TextSpan(text: '\n'),
          TextSpan(text: CollectionCardGuideOverlay.action, style: actionStyle),
        ],
      ),
    );
  }
}

/// 14 的排法。旁邊：對話框中線對著卡片上段（約 35% 高），人物在對話框下面（下面不夠就上面），
/// 靠外側；上下：對話框對著卡片中線，人物放在對話框外側。人物都只縮不變形，太小就不畫。
class _CardGuideLayout extends MultiChildLayoutDelegate {
  _CardGuideLayout({
    required this.target,
    required this.padding,
    required this.side,
    required this.bubbleWidth,
  });

  final Rect target;
  final EdgeInsets padding;
  final _CalloutSide side;
  final double bubbleWidth;

  @override
  void performLayout(Size size) {
    final area = Rect.fromLTRB(
      padding.left + _kEdge,
      padding.top + _kEdge,
      math.max(padding.left + _kEdge, size.width - padding.right - _kEdge),
      math.max(padding.top + _kEdge, size.height - padding.bottom - _kEdge),
    );
    final bubble = layoutChild(
      _GuidePart.bubble,
      BoxConstraints.tightFor(width: math.min(bubbleWidth, area.width)),
    );
    final tail = layoutChild(_GuidePart.tail, const BoxConstraints());
    final cardOnLeft = target.center.dx < size.width / 2;

    late final Offset bubbleAt;
    late final Offset tailAt;
    // 人物可以用的範圍（不碰卡片與對話框）。
    late final Rect figureRoom;
    // 人物貼哪一邊：true＝貼著範圍的下緣（放在對話框下面）。
    var figureHangsBelow = true;
    switch (side) {
      case _CalloutSide.right:
      case _CalloutSide.left:
        final left = side == _CalloutSide.right
            ? target.right + _kCardGap
            : target.left - _kCardGap - bubble.width;
        final top = _clamp(
          target.top + target.height * 0.35 - bubble.height / 2,
          area.top,
          area.bottom - bubble.height,
        );
        bubbleAt = Offset(left, top);
        final tailY = _clamp(
          top + bubble.height / 2 - tail.height / 2,
          top + _kHoleRadius,
          top + bubble.height - _kHoleRadius - tail.height,
        );
        tailAt = side == _CalloutSide.right
            ? Offset(left - tail.width + 1, tailY)
            : Offset(left + bubble.width - 1, tailY);
        final columnLeft =
            side == _CalloutSide.right ? target.right + _kCardGap : area.left;
        final columnRight =
            side == _CalloutSide.right ? area.right : target.left - _kCardGap;
        final below = Rect.fromLTRB(
          columnLeft,
          top + bubble.height + _kFigureGap,
          columnRight,
          area.bottom,
        );
        final above = Rect.fromLTRB(
          columnLeft,
          area.top,
          columnRight,
          top - _kFigureGap,
        );
        figureHangsBelow = _figureHeight(below) >= _kFigureMinHeight ||
            _figureHeight(above) < _kFigureMinHeight;
        figureRoom = figureHangsBelow ? below : above;
      case _CalloutSide.below:
      case _CalloutSide.above:
        final left = _clamp(
          target.center.dx - bubble.width / 2,
          area.left,
          area.right - bubble.width,
        );
        final top = side == _CalloutSide.below
            ? math.min(target.bottom + _kCardGap, area.bottom - bubble.height)
            : math.max(area.top, target.top - _kCardGap - bubble.height);
        bubbleAt = Offset(left, top);
        final tailX = _clamp(
          target.center.dx - tail.width / 2,
          left + _kHoleRadius,
          left + bubble.width - _kHoleRadius - tail.width,
        );
        tailAt = side == _CalloutSide.below
            ? Offset(tailX, top - tail.height + 1)
            : Offset(tailX, top + bubble.height - 1);
        // 人物放在對話框外側（離卡片那一欄遠的一邊），跟對話框同一段高度往外延伸。
        final roomLeft =
            cardOnLeft ? left + bubble.width + _kFigureGap : area.left;
        final roomRight = cardOnLeft ? area.right : left - _kFigureGap;
        figureHangsBelow = side == _CalloutSide.below;
        figureRoom = figureHangsBelow
            ? Rect.fromLTRB(roomLeft, top, roomRight, area.bottom)
            : Rect.fromLTRB(roomLeft, area.top, roomRight, top + bubble.height);
    }
    positionChild(_GuidePart.bubble, bubbleAt);
    positionChild(_GuidePart.tail, tailAt);

    var figureHeight = _figureHeight(figureRoom);
    if (figureHeight < _kFigureMinHeight) figureHeight = 0;
    final figure = layoutChild(
      _GuidePart.figure,
      BoxConstraints.tight(
        Size(figureHeight * _SydneyFigure.aspectRatio, figureHeight),
      ),
    );
    // 人物靠外側：說明在右邊就貼右緣，在左邊就貼左緣（上下排時跟著卡片的另一欄）。
    final hugRight = switch (side) {
      _CalloutSide.right => true,
      _CalloutSide.left => false,
      _CalloutSide.below || _CalloutSide.above => cardOnLeft,
    };
    positionChild(
      _GuidePart.figure,
      Offset(
        hugRight ? figureRoom.right - figure.width : figureRoom.left,
        figureHangsBelow ? figureRoom.top : figureRoom.bottom - figure.height,
      ),
    );
  }

  /// 人物在 [room] 裡最高能多高（保持原比例，最高約 220）。
  double _figureHeight(Rect room) {
    if (room.width <= 0 || room.height <= 0) return 0;
    return math.min(
      _kFigureMaxHeight,
      math.min(room.height, room.width / _SydneyFigure.aspectRatio),
    );
  }

  static double _clamp(double value, double min, double max) =>
      max < min ? min : value.clamp(min, max);

  @override
  bool shouldRelayout(_CardGuideLayout oldDelegate) =>
      oldDelegate.target != target ||
      oldDelegate.padding != padding ||
      oldDelegate.side != side ||
      oldDelegate.bubbleWidth != bubbleWidth;
}

/// 白色對話框。手指點它不做事（只有點暗掉的空白處才收起）；讀屏念 [semanticsLabel] 一次，
/// 點兩下或用關閉手勢收起。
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
      // 吃掉手指的點擊：不收起、也不穿到底下的背景攔截區。讀屏的點兩下走上面的
      // Semantics.onTap，不受影響。
      child: AbsorbPointer(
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

/// 對話框的小尾巴（裝飾；跟對話框一樣，點到不做事）。
class _GuideBubbleTail extends StatelessWidget {
  const _GuideBubbleTail({required this.direction});

  final AxisDirection direction;

  @override
  Widget build(BuildContext context) {
    final vertical =
        direction == AxisDirection.down || direction == AxisDirection.up;
    return AbsorbPointer(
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
/// 點到她不做事（不是空白處，不收起引導）。
class _SydneyFigure extends StatelessWidget {
  const _SydneyFigure({super.key});

  /// sydney_greeting.png 的寬高比（1023×1537）：先用它排出人物框，contain 保證整個人都在框裡。
  static const double aspectRatio = 1023 / 1537;
  static const String semanticsLabel = 'VibeSync Coach Sydney，欣欣';

  @override
  Widget build(BuildContext context) {
    return AbsorbPointer(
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
