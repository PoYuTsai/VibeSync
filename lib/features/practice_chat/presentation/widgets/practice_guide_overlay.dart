// 練習室首局引導的畫面（第 15A 至 18 幕）：Sydney、白色氣泡、指向與橘框。
//
// 只管畫與回報點擊：該不該顯示由聊天頁照 `practice_guide_policy.dart` 決定，這裡不送訊息、不讀額度、
// 不動回合。位置都跟著被講解的東西一起排版（只有提示按鈕的水平位置要畫完再量），不寫死座標，也不蓋
// 攔點擊的整頁遮罩。
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_icons.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../../partner/presentation/widgets/home_coach_presence.dart';
import '../../domain/practice_guide_policy.dart';
import 'practice_collection_guides.dart' show kCollectionGuideAccentInk;

/// 頁面兩側的留白，跟練習室各區塊的左右邊距一樣。
const double kPracticeGuideEdge = 16;

const double _kBubbleRadius = 22;
const double _kTailDepth = 9;
const double _kTailWidth = 18;

/// 每一幕 Sydney 的姿勢。跟著內容走，不隨機、不輪播。
HomeCoachPose practiceGuidePose(PracticeGuideStep step) => switch (step) {
      PracticeGuideStep.setup ||
      PracticeGuideStep.start =>
        HomeCoachPose.greeting,
      PracticeGuideStep.avatar => HomeCoachPose.tip,
      PracticeGuideStep.temperature => HomeCoachPose.thinking,
      PracticeGuideStep.hint => HomeCoachPose.encouragement,
    };

PracticeGuideStep practiceGuideStepOf(PracticeGuideCue cue) => switch (cue) {
      PracticeGuideCue.avatar => PracticeGuideStep.avatar,
      PracticeGuideCue.temperature => PracticeGuideStep.temperature,
      PracticeGuideCue.hint => PracticeGuideStep.hint,
    };

/// Sydney 的一張圖，大小由外面給。裝飾：讀屏不念、點不到；圖還沒載好也先佔著位置。
class PracticeGuideSydney extends StatelessWidget {
  const PracticeGuideSydney({super.key, required this.step});

  final PracticeGuideStep step;

  @override
  Widget build(BuildContext context) => IgnorePointer(
        child: Image.asset(
          practiceGuidePose(step).assetPath,
          fit: BoxFit.contain,
          alignment: Alignment.bottomCenter,
          filterQuality: FilterQuality.medium,
          gaplessPlayback: true,
          excludeFromSemantics: true,
          errorBuilder: (_, __, ___) => const SizedBox.shrink(),
        ),
      );
}

/// 圈住正在講解的東西：畫在外圍，不佔版面、不擋點擊。
class PracticeGuideRing extends StatelessWidget {
  const PracticeGuideRing({
    super.key,
    required this.visible,
    required this.radius,
    this.inset = EdgeInsets.zero,
    required this.child,
  });

  final bool visible;

  /// 框自己的圓角；大於短邊的一半就是膠囊或圓。
  final double radius;

  /// 框比 [child] 往外多出多少。
  final EdgeInsets inset;
  final Widget child;

  @override
  Widget build(BuildContext context) => CustomPaint(
        foregroundPainter: visible ? _RingPainter(radius, inset) : null,
        child: child,
      );
}

class _RingPainter extends CustomPainter {
  const _RingPainter(this.radius, this.inset);

  static const double _width = 2;

  final double radius;
  final EdgeInsets inset;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = inset.inflateRect(Offset.zero & size).deflate(_width / 2);
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        rect,
        Radius.circular(math.min(radius, rect.shortestSide / 2)),
      ),
      Paint()
        ..color = AppColors.ctaStart
        ..style = PaintingStyle.stroke
        ..strokeWidth = _width,
    );
  }

  @override
  bool shouldRepaint(_RingPainter oldDelegate) =>
      oldDelegate.radius != radius || oldDelegate.inset != inset;
}

/// 淡入＋微上移，走完（真的看得見了）才 [onShown]。減少動態效果時直接出現。
class _GuideEntrance extends StatefulWidget {
  const _GuideEntrance({super.key, this.onShown, required this.child});

  final VoidCallback? onShown;
  final Widget child;

  @override
  State<_GuideEntrance> createState() => _GuideEntranceState();
}

class _GuideEntranceState extends State<_GuideEntrance>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller =
      AnimationController(vsync: this, duration: AppMotion.enter);
  late final Animation<double> _shown =
      CurvedAnimation(parent: _controller, curve: AppMotion.easeOut);
  bool _started = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    if (MediaQuery.disableAnimationsOf(context)) {
      _controller.value = 1;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) widget.onShown?.call();
      });
    } else {
      _controller.forward().whenComplete(() {
        if (mounted) widget.onShown?.call();
      });
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => FadeTransition(
        opacity: _shown,
        child: AnimatedBuilder(
          animation: _shown,
          builder: (context, child) => Transform.translate(
            offset: Offset(0, (1 - _shown.value) * 8),
            child: child,
          ),
          child: widget.child,
        ),
      );
}

// ── 氣泡 ──────────────────────────────────────────────────────────────

const _kTitleStyle = TextStyle(
  color: AppColors.brandInk,
  fontWeight: FontWeight.w800,
  letterSpacing: 0,
);

const _kBodyStyle = TextStyle(
  color: AppColors.brandInk,
  fontWeight: FontWeight.w500,
  letterSpacing: 0,
);

TextStyle _titleStyle(double lineHeight) =>
    AppTypography.titleSmall.merge(_kTitleStyle).copyWith(height: lineHeight);

TextStyle _bodyStyle(double lineHeight) =>
    AppTypography.bodyMedium.merge(_kBodyStyle).copyWith(height: lineHeight);

/// 橘色關鍵字。
TextSpan _accent(String text) => TextSpan(
      text: text,
      style: TextStyle(
        color: kCollectionGuideAccentInk,
        fontWeight: FontWeight.w800,
      ),
    );

TextPainter _layout(
  BuildContext context,
  InlineSpan text,
  TextStyle style, {
  double maxWidth = double.infinity,
}) =>
    TextPainter(
      text: TextSpan(
        style: DefaultTextStyle.of(context).style.merge(style),
        children: [text],
      ),
      textDirection: Directionality.of(context),
      textScaler: MediaQuery.textScalerOf(context),
      locale: Localizations.maybeLocaleOf(context),
    )..layout(maxWidth: maxWidth);

double _lineWidth(BuildContext context, InlineSpan text, TextStyle style) {
  final painter = _layout(context, text, style);
  final width = painter.maxIntrinsicWidth;
  painter.dispose();
  return width;
}

double _textHeight(
  BuildContext context,
  InlineSpan text,
  TextStyle style,
  double maxWidth,
) {
  final painter = _layout(context, text, style, maxWidth: maxWidth);
  final height = painter.height;
  painter.dispose();
  return height;
}

/// 白色圓角氣泡，[tail] 畫它的尾巴；null＝沒有尾巴。
class _GuideBubble extends StatelessWidget {
  const _GuideBubble({super.key, this.tail, required this.child});

  final CustomPainter? tail;
  final Widget child;

  @override
  Widget build(BuildContext context) => CustomPaint(
        painter: tail,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(_kBubbleRadius),
          ),
          child: child,
        ),
      );
}

/// 往下的小尾巴。[at]：離氣泡左緣多遠；null＝正中間。
class _TailDown extends CustomPainter {
  const _TailDown(this.at);

  final double? at;

  @override
  void paint(Canvas canvas, Size size) {
    const half = _kTailWidth / 2;
    final x = math.max(
      _kBubbleRadius + half,
      math.min(at ?? size.width / 2, size.width - _kBubbleRadius - half),
    );
    // 根部伸進氣泡一點，兩塊白之間不會露出接縫。
    canvas.drawPath(
      Path()
        ..moveTo(x - half, size.height - 2)
        ..lineTo(x + half, size.height - 2)
        ..lineTo(x, size.height + _kTailDepth)
        ..close(),
      Paint()..color = Colors.white,
    );
  }

  @override
  bool shouldRepaint(_TailDown oldDelegate) => oldDelegate.at != at;
}

/// 往左的小尾巴，比氣泡的下緣高 [above]。氣泡比 [height] 還高時照 [height] 算（多的是往下長的）。
class _TailLeft extends CustomPainter {
  const _TailLeft(this.above, {this.height = double.infinity});

  final double above;
  final double height;

  @override
  void paint(Canvas canvas, Size size) {
    const half = _kTailWidth / 2;
    final y = math.min(size.height, height) - above;
    canvas.drawPath(
      Path()
        ..moveTo(2, y - half)
        ..lineTo(2, y + half)
        ..lineTo(-_kTailDepth, y)
        ..close(),
      Paint()..color = Colors.white,
    );
  }

  @override
  bool shouldRepaint(_TailLeft oldDelegate) =>
      oldDelegate.above != above || oldDelegate.height != height;
}

// ── 15A、15B：資料卡上的兩步 ─────────────────────────────────────────────

enum _StageSlot { photo, meter, guide }

/// 資料卡的下半：照片區、溫度計，再疊上兩步引導。沒有引導時整塊都是照片區。
///
/// 先量溫度計，才知道照片區到哪裡為止、Sydney 的腳停在哪；[guide] 拿到的高度限制是「照片區」到「連溫度計
/// 一起」，氣泡太高時可以往下蓋住已經調暗的溫度計。
class PracticeSetupStage extends StatelessWidget {
  const PracticeSetupStage({
    super.key,
    required this.photo,
    this.meter,
    this.guide,
  });

  final Widget photo;
  final Widget? meter;
  final Widget? guide;

  @override
  Widget build(BuildContext context) => CustomMultiChildLayout(
        delegate: _StageDelegate(),
        children: [
          LayoutId(id: _StageSlot.photo, child: photo),
          if (meter case final meter?)
            LayoutId(id: _StageSlot.meter, child: meter),
          if (guide case final guide?)
            LayoutId(id: _StageSlot.guide, child: guide),
        ],
      );
}

class _StageDelegate extends MultiChildLayoutDelegate {
  @override
  void performLayout(Size size) {
    final wide = BoxConstraints(
      minWidth: size.width,
      maxWidth: size.width,
      maxHeight: size.height,
    );
    final meter = hasChild(_StageSlot.meter)
        ? layoutChild(_StageSlot.meter, wide).height
        : 0.0;
    final photo = size.height - meter;
    layoutChild(_StageSlot.photo, wide.tighten(height: photo));
    positionChild(_StageSlot.photo, Offset.zero);
    if (hasChild(_StageSlot.meter)) {
      positionChild(_StageSlot.meter, Offset(0, photo));
    }
    if (hasChild(_StageSlot.guide)) {
      layoutChild(_StageSlot.guide, wide.copyWith(minHeight: photo));
      positionChild(_StageSlot.guide, Offset.zero);
    }
  }

  @override
  bool shouldRelayout(_StageDelegate oldDelegate) => false;
}

/// 兩步共用的一組尺寸。只看照片區的大小，跟走到哪一步無關，所以換步時 Sydney 一點都不會動。
@immutable
class PracticeSetupGuideLayout {
  const PracticeSetupGuideLayout._({
    required this.sydney,
    required this.bubbleLeft,
    required this.bubbleRight,
    required this.floor,
    required this.tight,
    required this.handAbove,
  });

  factory PracticeSetupGuideLayout.of(Size photo) {
    const pose = HomeCoachPose.greeting;
    // 390×844 的基準：圖寬 158、左緣 −3。
    const width = 158.0;
    const left = -3.0;
    final height = width / pose.aspectRatio;
    final figureHeight = height * pose.figureHeightFraction;
    final figureRight =
        left + width * (pose.figureCenterX + pose.figureWidthFraction / 2);
    final floor = photo.height - _lift;
    final scale = [
      1.0,
      (floor - _top) / figureHeight,
      (photo.width - kPracticeGuideEdge - _bubbleWidth - _gap) / figureRight,
    ].reduce(math.min).clamp(0.4, 1.0);
    return PracticeSetupGuideLayout._(
      sydney: Rect.fromLTWH(
        left * scale,
        floor - height * scale,
        width * scale,
        height * scale,
      ),
      bubbleLeft: figureRight * scale + _gap,
      bubbleRight: _bubbleRight(photo.width),
      floor: floor,
      tight: photo.height < 230,
      handAbove: height * scale * 0.53,
    );
  }

  /// 夠放下最長的一句「她回覆後，可以看接話提示。」不折行。
  static const double _bubbleWidth = 226;
  static const double _gap = 2;

  /// 人物與氣泡離照片區下緣一點點，不貼著溫度計；離上緣也留一點。
  static const double _lift = 2;
  static const double _top = 4;

  final Rect sydney;
  final double bubbleLeft;
  final double bubbleRight;

  /// Sydney 的腳底，平常也是氣泡的下緣。
  final double floor;

  /// 氣泡站在 [floor] 上最高能長到多高。
  double get maxRise => floor - _top;

  /// 照片區很矮（小螢幕、大字）：收緊氣泡的留白。
  final bool tight;

  /// Sydney 揮的那隻手離腳底多高，15A 的尾巴指向它。
  final double handAbove;

  static double _bubbleRight(double pageWidth) =>
      math.min(pageWidth - kPracticeGuideEdge, 428);

  /// 15B 的長尾巴與箭頭在哪一條直線上（離畫面左緣）。照片區與下面那一列都照它對齊。
  static double pointerX(double pageWidth) => _bubbleRight(pageWidth) - 76;
}

/// 15A、15B：疊在照片區上的 Sydney 與氣泡，放進 [PracticeSetupStage] 用。
///
/// 只有氣泡擋得住點擊；Sydney 底下照樣能捲。
class PracticeSetupGuide extends StatelessWidget {
  const PracticeSetupGuide({
    super.key,
    required this.step,
    required this.girlName,
    required this.onNext,
  });

  static const sydneyKey = ValueKey('practice-guide-sydney');

  /// 畫面夠不夠高放這兩步。最矮的直向手機是 568；橫放的手機只有 320 到 440，照片區剩不到一行字，氣泡會蓋住自己的
  /// 按鈕。放不下就不出現（開聊鈕照常能按），轉回直向再從同一步接下去。
  static bool fits(BuildContext context) =>
      MediaQuery.sizeOf(context).height >= 560;

  /// 讀屏的順序（[OrdinalSortKey]）：第幾步 → 兩項已鎖定的設定 → 說明 → 下一顆能按的按鈕。
  static const double stepOrder = 1;
  static const double difficultyOrder = 2;
  static const double modeOrder = 3;
  static const double lockOrder = 4;
  static const double messageOrder = 5;
  static const double quotaOrder = 6;
  static const double actionOrder = 7;

  final PracticeGuideStep step;
  final String girlName;
  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
        builder: (context, area) {
          final layout = PracticeSetupGuideLayout.of(
            Size(area.maxWidth, area.minHeight),
          );
          return SizedBox(
            height: area.maxHeight,
            child: Stack(
              clipBehavior: Clip.none,
              children: [
                Positioned.fromRect(
                  rect: layout.sydney,
                  child: PracticeGuideSydney(key: sydneyKey, step: step),
                ),
                Positioned.fill(
                  child: CustomSingleChildLayout(
                    delegate: _SetupBubblePlace(layout),
                    child: _GuideEntrance(
                      key: ValueKey(step),
                      child: _SetupBubble(
                        step: step,
                        girlName: girlName,
                        layout: layout,
                        tailToStart: _TailToStart(
                          x: PracticeSetupGuideLayout.pointerX(area.maxWidth) -
                              layout.bubbleLeft,
                          length: area.maxHeight - layout.floor,
                          height: layout.maxRise,
                        ),
                        onNext: onNext,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          );
        },
      );

  /// 換到這一步時讀屏要念的整段話。
  static String speech(PracticeGuideStep step, String girlName) =>
      '${_counterSpeech(step)}。${_message(step, girlName)}';

  static String _counterSpeech(PracticeGuideStep step) =>
      step == PracticeGuideStep.setup ? '第 1 步，共 2 步' : '第 2 步，共 2 步';

  static String _message(PracticeGuideStep step, String girlName) =>
      step == PracticeGuideStep.setup
          ? '一般難度，台灣女生真實體感。新手模式，她回覆後，可以看接話提示。'
          : '換你開場囉！點「開始和她聊」，跟 $girlName 打個招呼吧！';
}

/// 氣泡平常跟 Sydney 站在同一條線上，往上長；長不下才往下蓋住溫度計。
class _SetupBubblePlace extends SingleChildLayoutDelegate {
  const _SetupBubblePlace(this.layout);

  final PracticeSetupGuideLayout layout;

  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) =>
      BoxConstraints(
        minWidth: layout.bubbleRight - layout.bubbleLeft,
        maxWidth: layout.bubbleRight - layout.bubbleLeft,
        maxHeight: math.max(
          0,
          constraints.maxHeight - PracticeSetupGuideLayout._top,
        ),
      );

  @override
  Offset getPositionForChild(Size size, Size childSize) => Offset(
        layout.bubbleLeft,
        math.max(
          PracticeSetupGuideLayout._top,
          layout.floor - childSize.height,
        ),
      );

  @override
  bool shouldRelayout(_SetupBubblePlace oldDelegate) =>
      oldDelegate.layout.bubbleLeft != layout.bubbleLeft ||
      oldDelegate.layout.bubbleRight != layout.bubbleRight ||
      oldDelegate.layout.floor != layout.floor;
}

/// 15B 的長尾巴：從氣泡一路往下 [length]，接到扣額說明那一列的箭頭。氣泡比 [height] 還高時照 [height] 算。
class _TailToStart extends CustomPainter {
  const _TailToStart({
    required this.x,
    required this.length,
    required this.height,
  });

  /// 離氣泡左緣多遠。
  final double x;
  final double length;
  final double height;

  @override
  void paint(Canvas canvas, Size size) => canvas.drawPath(
        Path()
          ..moveTo(x - 11, size.height - 2)
          ..lineTo(x + 11, size.height - 2)
          ..lineTo(x, math.min(size.height, height) + length)
          ..close(),
        Paint()..color = Colors.white,
      );

  @override
  bool shouldRepaint(_TailToStart oldDelegate) =>
      oldDelegate.x != x ||
      oldDelegate.length != length ||
      oldDelegate.height != height;
}

class _SetupBubble extends StatelessWidget {
  const _SetupBubble({
    required this.step,
    required this.girlName,
    required this.layout,
    required this.tailToStart,
    required this.onNext,
  });

  final PracticeGuideStep step;
  final String girlName;
  final PracticeSetupGuideLayout layout;
  final CustomPainter tailToStart;
  final VoidCallback onNext;

  @override
  Widget build(BuildContext context) {
    final setup = step == PracticeGuideStep.setup;
    final tight = layout.tight;
    final lineHeight = tight ? 1.3 : 1.4;
    final padding = EdgeInsets.symmetric(
      horizontal: tight ? 13 : 14,
      vertical: tight ? 9 : 14,
    );
    final titleStyle = _titleStyle(lineHeight);
    final bodyStyle = _bodyStyle(lineHeight);
    final inner = layout.bubbleRight - layout.bubbleLeft - padding.horizontal;

    final List<Widget> lines;
    if (setup) {
      final accent = titleStyle.copyWith(color: kCollectionGuideAccentInk);
      lines = [
        Text('一般難度', style: accent),
        Text('台灣女生真實體感', style: bodyStyle),
        SizedBox(height: tight ? 4 : 10),
        Text('新手模式', style: accent),
        Text('她回覆後，可以看接話提示。', style: bodyStyle),
      ];
    } else {
      final greeting = '跟 $girlName 打個招呼吧！';
      final named =
          _lineWidth(context, TextSpan(text: greeting), bodyStyle) <= inner;
      lines = [
        Text('換你開場囉！', style: titleStyle),
        SizedBox(height: tight ? 2 : 6),
        Text.rich(
          TextSpan(
            children: [
              const TextSpan(text: '點'),
              _accent('「開始和她聊」'),
              TextSpan(text: '，\n${named ? greeting : '跟她打個招呼吧！'}'),
            ],
          ),
          style: bodyStyle,
        ),
      ];
    }

    return _GuideBubble(
      key: ValueKey(setup ? 'practice-guide-15a' : 'practice-guide-15b'),
      tail: setup
          ? _TailLeft(layout.handAbove, height: layout.maxRise)
          : tailToStart,
      child: Stack(
        children: [
          Padding(
            padding: padding,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Flexible(
                  child: Semantics(
                    container: true,
                    sortKey:
                        const OrdinalSortKey(PracticeSetupGuide.messageOrder),
                    label: PracticeSetupGuide._message(step, girlName),
                    child: ExcludeSemantics(
                      child: SingleChildScrollView(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: lines,
                        ),
                      ),
                    ),
                  ),
                ),
                if (setup) ...[
                  SizedBox(height: tight ? 6 : 12),
                  Semantics(
                    container: true,
                    sortKey:
                        const OrdinalSortKey(PracticeSetupGuide.actionOrder),
                    child: BrandPrimaryButton(
                      key: const ValueKey('practice-guide-next'),
                      label: '下一步',
                      trailingIcon: TablerIcons.arrow_right,
                      verticalPadding: tight ? 10 : 12,
                      onPressed: onNext,
                    ),
                  ),
                ],
              ],
            ),
          ),
          Positioned(
            top: padding.top,
            right: padding.right,
            child: Semantics(
              container: true,
              sortKey: const OrdinalSortKey(PracticeSetupGuide.stepOrder),
              label: PracticeSetupGuide._counterSpeech(step),
              child: ExcludeSemantics(
                child: Text(
                  setup ? '1 / 2' : '2 / 2',
                  style: AppTypography.caption.copyWith(
                    color: AppColors.glassTextSecondary,
                    height: 15 * lineHeight / 12,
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

/// 扣額說明那一列：15B 時在長尾巴底下多一個往下的箭頭。兩步的換行一樣，這一列的高度才不會變。
class PracticeSetupGuideQuotaRow extends StatelessWidget {
  const PracticeSetupGuideQuotaRow({
    super.key,
    required this.step,
    required this.child,
  });

  /// 正在走哪一步；null＝不引導，照原樣。
  final PracticeGuideStep? step;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    if (step == null) return child;
    return LayoutBuilder(
      builder: (context, row) {
        const arrow = 20.0;
        final x = PracticeSetupGuideLayout.pointerX(
              row.maxWidth + kPracticeGuideEdge * 2,
            ) -
            kPracticeGuideEdge;
        return Stack(
          clipBehavior: Clip.none,
          children: [
            Padding(
              padding: EdgeInsets.only(right: row.maxWidth - x + arrow / 2),
              child: child,
            ),
            if (step == PracticeGuideStep.start)
              Positioned(
                left: x - arrow / 2,
                width: arrow,
                top: 0,
                bottom: 0,
                child: const _GuideArrow(TablerIcons.arrow_down, size: arrow),
              ),
          ],
        );
      },
    );
  }
}

/// 橘色短箭頭（裝飾）。
class _GuideArrow extends StatelessWidget {
  const _GuideArrow(this.icon, {required this.size});

  final IconData icon;
  final double size;

  @override
  Widget build(BuildContext context) => IgnorePointer(
        child: ExcludeSemantics(
          child: OverflowBox(
            minWidth: 0,
            minHeight: 0,
            maxWidth: size,
            maxHeight: size,
            child: Icon(icon, size: size, color: AppColors.ctaStart),
          ),
        ),
      );
}

// ── 16、17、18：聊天室的三個提醒 ─────────────────────────────────────────

/// 一個提醒的文案。名字排不下一行時改成不帶名字的說法。
class _CueCopy {
  const _CueCopy._({required this.title, required this.body});

  factory _CueCopy.of(PracticeGuideCue cue, String? girlName) => switch (cue) {
        PracticeGuideCue.avatar => _CueCopy._(
            title: TextSpan(
              children: [
                TextSpan(text: girlName == null ? '點她的' : '點 $girlName 的'),
                _accent('大頭貼'),
              ],
            ),
            body: const TextSpan(text: '看看她的簡介和興趣，\n找個話題開場吧！'),
          ),
        PracticeGuideCue.temperature => _CueCopy._(
            title: TextSpan(
              children: [const TextSpan(text: '新手模式的'), _accent('溫度計')],
            ),
            body: const TextSpan(text: '你怎麼回，會影響聊天溫度。\n她回覆後，就能看到變化。'),
          ),
        PracticeGuideCue.hint => _CueCopy._(
            title: TextSpan(
              children: [
                const TextSpan(text: '試試 '),
                _accent('Hint'),
                const TextSpan(text: ' 吧！'),
              ],
            ),
            body: TextSpan(
              children: [
                const TextSpan(text: '不知道怎麼接時，\n點「'),
                _accent('提示'),
                const TextSpan(text: '」看回覆建議。'),
              ],
            ),
          ),
      };

  final TextSpan title;
  final TextSpan body;

  String get speech =>
      '${title.toPlainText()}${_endsSentence ? '' : '。'}${body.toPlainText().replaceAll('\n', '')}';

  bool get _endsSentence => title.toPlainText().endsWith('！');
}

/// 這個提醒完整的一段話（讀屏念的）。
String practiceGuideCueSpeech(PracticeGuideCue cue, String girlName) =>
    _CueCopy.of(cue, girlName).speech;

/// 氣泡的留白與行距；空間不夠時收緊。
enum _CueDensity {
  regular(vertical: 12, horizontal: 14, gap: 4, lineHeight: 1.4),
  compact(vertical: 8, horizontal: 12, gap: 2, lineHeight: 1.3);

  const _CueDensity({
    required this.vertical,
    required this.horizontal,
    required this.gap,
    required this.lineHeight,
  });

  final double vertical;
  final double horizontal;
  final double gap;
  final double lineHeight;

  /// 標題那一列右邊讓給 × 的寬度。
  double get closeReserve => 34 - horizontal;
}

/// 這一塊排成什麼樣子：人物縮多小、氣泡從哪裡開始。
class _CueLayout {
  const _CueLayout({
    required this.scale,
    required this.density,
    required this.bubbleLeft,
    required this.bubbleHeight,
    required this.copy,
  });

  /// 人物的可見高約 126，放在 95×143 的位置裡，下緣對齊。
  static const double _slotWidth = 95;
  static const double _slotHeight = 143;
  static const double _figureHeight = 126;

  /// 再小就看不清手勢了：不畫人物。
  static const double _minScale = 0.5;

  /// `sydney_tip.png` 食指尖在圖寬的哪裡（1023 寬的畫布量到 194）。
  static const double _tipFingerX = 194 / 1023;

  /// 食指尖比頭頂低多少（人物高的比例）。
  static const double _tipFingerDrop = 0.161;

  /// 0＝不畫人物。
  final double scale;
  final _CueDensity density;
  final double bubbleLeft;
  final double bubbleHeight;
  final _CueCopy copy;

  static bool _tailBelow(PracticeGuideCue cue) =>
      cue != PracticeGuideCue.avatar;

  static double _tailRoom(PracticeGuideCue cue) =>
      _tailBelow(cue) ? _kTailDepth + 2 : 0;

  double height(PracticeGuideCue cue) =>
      math.max(_slotHeight * scale, bubbleHeight + _tailRoom(cue));

  /// 圖檔在這一塊裡的位置（離左緣）與大小。
  static ({double left, double width, double height}) image(
    PracticeGuideCue cue,
    double scale,
    double targetX,
  ) {
    final pose = practiceGuidePose(practiceGuideStepOf(cue));
    final height = _figureHeight * scale / pose.figureHeightFraction;
    final width = height * pose.aspectRatio;
    return (
      // 16 用食指尖對準頭像；其他兩幕把人物置中在自己的位置裡。
      left: cue == PracticeGuideCue.avatar
          ? targetX - _tipFingerX * width
          : _slotWidth * scale / 2 - pose.figureCenterX * width,
      width: width,
      height: height,
    );
  }

  static double _bubbleLeft(
    PracticeGuideCue cue,
    double scale,
    double targetX,
  ) {
    if (scale == 0) return 0;
    if (cue != PracticeGuideCue.avatar) return _slotWidth * scale + 3;
    final pose = practiceGuidePose(PracticeGuideStep.avatar);
    final figure = image(cue, scale, targetX);
    return figure.left +
        figure.width * (pose.figureCenterX + pose.figureWidthFraction / 2) +
        _kTailDepth +
        3;
  }

  /// 在 [width]×[maxHeight] 裡能用的最大排法；null＝連只放文字都不夠。
  ///
  /// 先保住每一句不折行，人物從原尺寸往下縮；再收緊留白；折行也排不下才拿掉人物。
  static _CueLayout? of(
    BuildContext context, {
    required PracticeGuideCue cue,
    required String girlName,
    required double width,
    required double maxHeight,
    required double targetX,
    bool figureRequired = false,
  }) {
    final named = _CueCopy.of(cue, girlName);
    final short = _CueCopy.of(cue, null);
    final tailRoom = _tailRoom(cue);

    _CueLayout? fit(double scale, _CueDensity density, {required bool wrap}) {
      final left = _bubbleLeft(cue, scale, targetX);
      final inner = width - left - density.horizontal * 2;
      final titleInner = inner - density.closeReserve;
      if (titleInner < 60) return null;
      final titleStyle = _titleStyle(density.lineHeight);
      final bodyStyle = _bodyStyle(density.lineHeight);
      final copy = _lineWidth(context, named.title, titleStyle) <= titleInner
          ? named
          : short;
      if (!wrap &&
          (_lineWidth(context, copy.title, titleStyle) > titleInner ||
              _lineWidth(context, copy.body, bodyStyle) > inner)) {
        return null;
      }
      final height = density.vertical * 2 +
          _textHeight(context, copy.title, titleStyle, titleInner) +
          density.gap +
          _textHeight(context, copy.body, bodyStyle, inner);
      if (math.max(_slotHeight * scale, height + tailRoom) > maxHeight) {
        return null;
      }
      return _CueLayout(
        scale: scale,
        density: density,
        bubbleLeft: left,
        bubbleHeight: height,
        copy: copy,
      );
    }

    for (final wrap in [false, true]) {
      for (final density in _CueDensity.values) {
        for (var step = 20; step * 0.05 >= _minScale; step--) {
          final layout = fit(step * 0.05, density, wrap: wrap);
          if (layout != null) return layout;
        }
      }
    }
    if (figureRequired) return null;
    for (final density in _CueDensity.values) {
      final layout = fit(0, density, wrap: true);
      if (layout != null) return layout;
    }
    return null;
  }
}

/// 16、17、18：排在被講解的東西旁邊的一塊——Sydney、氣泡與指向。
///
/// 高度在 [maxHeight] 以內放得下 Sydney 就用；放不下（鍵盤、大字、小螢幕）可以長到 [tightHeight]，依序縮小
/// 人物、收緊留白、拿掉人物，還是不夠就只留標題那一句。
class PracticeGuideCueBlock extends StatelessWidget {
  const PracticeGuideCueBlock({
    super.key,
    required this.cue,
    required this.girlName,
    required this.maxHeight,
    double? tightHeight,
    this.targetX,
    required this.onDismiss,
    required this.onShown,
  }) : tightHeight = tightHeight ?? maxHeight;

  final PracticeGuideCue cue;
  final String girlName;
  final double maxHeight;
  final double tightHeight;

  /// 被講解的東西的中心離這一塊左緣多遠；null＝整條都在下面，尾巴在氣泡中間。
  final double? targetX;
  final VoidCallback onDismiss;
  final VoidCallback onShown;

  /// 只剩標題那一句時多高（含往下的尾巴）：再矮就放不下任何提醒。
  static const double shortHeight = _kShortCueHeight + _kTailDepth + 2;

  /// 這麼高的話放不放得下帶 Sydney 的版本。
  static bool fitsWithFigure(
    BuildContext context, {
    required PracticeGuideCue cue,
    required String girlName,
    required double width,
    required double maxHeight,
    required double targetX,
  }) =>
      _CueLayout.of(
        context,
        cue: cue,
        girlName: girlName,
        width: width,
        maxHeight: maxHeight,
        targetX: targetX,
        figureRequired: true,
      ) !=
      null;

  @override
  Widget build(BuildContext context) => _GuideEntrance(
        onShown: onShown,
        child: LayoutBuilder(
          builder: (context, area) => _build(context, area.maxWidth),
        ),
      );

  Widget _build(BuildContext context, double width) {
    final targetX = this.targetX ?? width / 2;
    _CueLayout? within(double height, {required bool figureRequired}) =>
        _CueLayout.of(
          context,
          cue: cue,
          girlName: girlName,
          width: width,
          maxHeight: height,
          targetX: targetX,
          figureRequired: figureRequired,
        );
    final layout = within(maxHeight, figureRequired: true) ??
        within(tightHeight, figureRequired: false);
    if (layout == null) {
      return Padding(
        padding: const EdgeInsets.only(bottom: _kTailDepth + 2),
        child: _ShortCue(
          cue: cue,
          girlName: girlName,
          tail: _TailDown(this.targetX),
          onDismiss: onDismiss,
        ),
      );
    }
    final height = layout.height(cue);
    final scale = layout.scale;
    final figure = _CueLayout.image(cue, scale, targetX);
    final below = _CueLayout._tailBelow(cue);
    return SizedBox(
      height: height,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          if (scale > 0)
            Positioned(
              left: figure.left,
              bottom: 0,
              width: figure.width,
              height: figure.height,
              child: PracticeGuideSydney(
                key: PracticeSetupGuide.sydneyKey,
                step: practiceGuideStepOf(cue),
              ),
            ),
          if (scale > 0 && cue == PracticeGuideCue.avatar)
            _avatarArrow(height, scale, targetX),
          Positioned(
            left: layout.bubbleLeft,
            right: 0,
            bottom: below
                ? _kTailDepth + 2
                : math.max(0, (height - layout.bubbleHeight) / 2),
            child: _CueBubble(
              cue: cue,
              copy: layout.copy,
              speech: practiceGuideCueSpeech(cue, girlName),
              density: layout.density,
              tail: below
                  ? _TailDown(
                      this.targetX == null ? null : targetX - layout.bubbleLeft,
                    )
                  : _TailLeft(layout.bubbleHeight / 2),
              onDismiss: onDismiss,
            ),
          ),
        ],
      ),
    );
  }

  /// 頭像和食指尖中間的短箭頭。
  Widget _avatarArrow(double height, double scale, double targetX) {
    final fingertip = height -
        _CueLayout._figureHeight * scale * (1 - _CueLayout._tipFingerDrop);
    final size = (fingertip - 8).clamp(10.0, 18.0);
    return Positioned(
      left: targetX - size / 2,
      top: math.max(0, (fingertip + 2 - size) / 2),
      width: size,
      height: size,
      child: _GuideArrow(TablerIcons.arrow_up, size: size),
    );
  }
}

class _CueBubble extends StatelessWidget {
  const _CueBubble({
    required this.cue,
    required this.copy,
    required this.speech,
    required this.density,
    required this.tail,
    required this.onDismiss,
  });

  final PracticeGuideCue cue;
  final _CueCopy copy;
  final String speech;
  final _CueDensity density;
  final CustomPainter tail;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) => _GuideBubble(
        key: _bubbleKey(cue),
        tail: tail,
        child: Stack(
          children: [
            Semantics(
              container: true,
              label: speech,
              child: ExcludeSemantics(
                child: Padding(
                  padding: EdgeInsets.symmetric(
                    horizontal: density.horizontal,
                    vertical: density.vertical,
                  ),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Padding(
                        padding: EdgeInsets.only(right: density.closeReserve),
                        child: Text.rich(
                          copy.title,
                          style: _titleStyle(density.lineHeight),
                        ),
                      ),
                      SizedBox(height: density.gap),
                      Text.rich(
                        copy.body,
                        style: _bodyStyle(density.lineHeight),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            Positioned(
              top: 0,
              right: 0,
              child: _DismissButton(onPressed: onDismiss),
            ),
          ],
        ),
      );
}

ValueKey<String> _bubbleKey(PracticeGuideCue cue) =>
    ValueKey('practice-guide-${cue.name}');

/// 只有一句的氣泡：放不下整段時用。高度剛好是 × 的可點高度。
const double _kShortCueHeight = _DismissButton.size;

class _ShortCue extends StatelessWidget {
  const _ShortCue({
    required this.cue,
    required this.girlName,
    required this.tail,
    required this.onDismiss,
  });

  final PracticeGuideCue cue;
  final String girlName;
  final CustomPainter tail;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) => SizedBox(
        height: _kShortCueHeight,
        child: LayoutBuilder(
          builder: (context, area) {
            const padding = 14.0;
            final style = _titleStyle(1.2);
            final named = _CueCopy.of(cue, girlName);
            final fits = _lineWidth(context, named.title, style) <=
                area.maxWidth - padding - _DismissButton.size;
            return _GuideBubble(
              key: _bubbleKey(cue),
              tail: tail,
              child: Row(
                children: [
                  const SizedBox(width: padding),
                  Expanded(
                    child: Semantics(
                      container: true,
                      label: practiceGuideCueSpeech(cue, girlName),
                      child: ExcludeSemantics(
                        child: Text.rich(
                          (fits ? named : _CueCopy.of(cue, null)).title,
                          style: style,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ),
                  _DismissButton(onPressed: onDismiss),
                ],
              ),
            );
          },
        ),
      );
}

/// 第 16 幕放不下整塊時，塞在大頭貼右邊那一格裡的一句。
class PracticeGuideAvatarCueInline extends StatelessWidget {
  const PracticeGuideAvatarCueInline({
    super.key,
    required this.girlName,
    required this.onDismiss,
    required this.onShown,
  });

  final String girlName;
  final VoidCallback onDismiss;
  final VoidCallback onShown;

  @override
  Widget build(BuildContext context) => _GuideEntrance(
        onShown: onShown,
        child: _ShortCue(
          cue: PracticeGuideCue.avatar,
          girlName: girlName,
          tail: const _TailLeft(_kShortCueHeight / 2),
          onDismiss: onDismiss,
        ),
      );
}

class _DismissButton extends StatelessWidget {
  const _DismissButton({required this.onPressed});

  static const double size = 44;

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => SizedBox.square(
        dimension: size,
        child: IconButton(
          key: const ValueKey('practice-guide-dismiss'),
          onPressed: onPressed,
          tooltip: '關閉說明',
          icon: const Icon(TablerIcons.x, size: 16),
          style: IconButton.styleFrom(
            foregroundColor: AppColors.glassTextSecondary,
            minimumSize: const Size.square(size),
            padding: EdgeInsets.zero,
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          ),
        ),
      );
}

/// 每次畫完量一次 [target] 的中心在這一塊裡的水平位置，尾巴才會指著真的那顆按鈕。量到之前先用
/// [fallback]；水平位置不影響高度，更新時版面不會跳。
class PracticeGuideTargetX extends StatefulWidget {
  const PracticeGuideTargetX({
    super.key,
    required this.target,
    required this.fallback,
    required this.builder,
  });

  final GlobalKey target;
  final double Function(double width) fallback;
  final Widget Function(BuildContext context, double targetX) builder;

  @override
  State<PracticeGuideTargetX> createState() => _PracticeGuideTargetXState();
}

class _PracticeGuideTargetXState extends State<PracticeGuideTargetX> {
  double? _x;

  void _measure() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final target = widget.target.currentContext?.findRenderObject();
      final self = context.findRenderObject();
      if (target is! RenderBox ||
          self is! RenderBox ||
          !target.hasSize ||
          !self.hasSize) {
        return;
      }
      final center = self
          .globalToLocal(target.localToGlobal(target.size.center(Offset.zero)));
      if (_x != null && (_x! - center.dx).abs() < 0.5) return;
      setState(() => _x = center.dx);
    });
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(
        builder: (context, area) {
          _measure();
          return widget.builder(
            context,
            _x ?? widget.fallback(area.maxWidth),
          );
        },
      );
}
