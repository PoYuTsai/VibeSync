// lib/features/partner/presentation/widgets/home_coach_stage.dart
//
// 首頁 v1.1：Sydney 永遠在首頁，而且只有一個人物圖層。
//
// - 沒有對象時，人物在主視覺卡右側（[HomeCoachHeroSlot]）；捲到頭頂快被固定
//   頂欄遮住時，同一個姿勢移進頂欄（[HomeCoachDockSlot]）；捲回去再放大。
// - 有對象、主視覺放不下或字級放大造成重疊時，頁面不放主視覺槽，人物直接停
//   在頂欄。
// - 兩個位置之間的交接由 [HomeCoachStage] 的交接層畫「同一個人物」：交接中兩
//   個槽都不畫，只畫交接層；停住時只畫停住的那個槽。所以不會消失、不會同時
//   出現兩個人物，槽位本身一直保留排版空間，也不會推動文字。
//
// 為了讓第一幀就畫在正確的位置，「畫哪一個」在 paint 階段才決定：控制器的
// 通知只會讓 render object 重畫（markNeedsPaint），不會觸發 rebuild，所以
// 槽位在 build 期間掛上／拿掉時通知也是安全的。
import 'dart:math';
import 'dart:ui' show lerpDouble;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import 'home_coach_presence.dart';

/// 主視覺卡裡人物的標準高（390pt 寬畫面，頭頂到腳底）。
const double kHomeCoachHeroFigureHeight = 211;

/// 主視覺卡裡人物頭頂離卡片上緣的距離。
const double kHomeCoachHeroHeadTop = 15;

/// 主視覺卡裡人物框右緣離卡片右緣的距離。390pt 畫面人物中心約在 x=271。
const double kHomeCoachHeroRightInset = 10;

/// 主視覺人物縮到這個比例以下就改用頂欄版（窄螢幕、大字級）。
const double kHomeCoachHeroMinScale = 0.8;

/// 頂欄人物區與其中的人物尺寸。
const Size kHomeCoachDockSize = Size(64, 60);
const double kHomeCoachDockFigureHeight = 96;
const double kHomeCoachDockHeadTop = 3;

const String _kCoachSemanticsLabel = 'VibeSync Coach Sydney，欣欣';

/// 解碼尺寸：主視覺人物最高 [kHomeCoachHeroFigureHeight]，換算成畫布高（四個
/// 姿勢裡人物佔比最小的那張畫布最高）再乘螢幕倍率。四個姿勢、主視覺、頂欄與
/// 交接層都用同一個尺寸，共用同一份解碼快取，不會為了頂欄小圖再解一次原圖。
ImageProvider coachPoseImageProvider(
  HomeCoachPose pose,
  double devicePixelRatio,
) {
  final minHeightFraction =
      HomeCoachPose.values.map((p) => p.figureHeightFraction).reduce(min);
  final canvasHeight = kHomeCoachHeroFigureHeight / minHeightFraction;
  final decodeHeight = (canvasHeight * devicePixelRatio).ceil();
  return ResizeImage(AssetImage(pose.assetPath), height: decodeHeight);
}

/// 人物下緣淡出的位置，皆為人物高的比例（0＝頭頂、1＝腳底）。
@immutable
class CoachFigureFade {
  const CoachFigureFade(this.start, this.end);

  /// 從這裡開始變透明。
  final double start;

  /// 到這裡完全透明，以下不畫。
  final double end;

  /// 主視覺：裙擺淡出到「分析聊天」按鈕後方。
  static const hero = CoachFigureFade(0.72, 0.92);

  /// 頂欄：上半身，切在頂欄下緣。
  static const dock = CoachFigureFade(0.49, 0.594);

  static CoachFigureFade lerp(CoachFigureFade a, CoachFigureFade b, double t) =>
      CoachFigureFade(
        lerpDouble(a.start, b.start, t)!,
        lerpDouble(a.end, b.end, t)!,
      );

  /// 在高度為 `figureHeight × boxEnd` 的人物框上畫淡出遮罩（dstIn）。
  Shader shaderFor(Rect bounds, {required double boxEnd}) {
    final from = (start / boxEnd).clamp(0.0, 1.0);
    final to = (end / boxEnd).clamp(from, 1.0);
    return LinearGradient(
      begin: Alignment.topCenter,
      end: Alignment.bottomCenter,
      colors: const [
        Colors.white,
        Colors.white,
        Colors.transparent,
        Colors.transparent,
      ],
      stops: [0, from, to, 1],
    ).createShader(bounds);
  }

  @override
  bool operator ==(Object other) =>
      other is CoachFigureFade && other.start == start && other.end == end;

  @override
  int get hashCode => Object.hash(start, end);
}

/// 一個姿勢的人物（含下緣淡出）。以「人物框」排版：寬＝人物高 × 四個姿勢裡
/// 最寬的寬高比、頭頂貼齊上緣、人物中心對齊框的中線、高到淡出結束為止。四個
/// 姿勢同高、同中心、同頭頂，換姿勢時框的尺寸不變。
class CoachFigureView extends StatelessWidget {
  const CoachFigureView({
    super.key,
    required this.pose,
    required this.figureHeight,
    this.fade = CoachFigureFade.hero,
  });

  final HomeCoachPose pose;
  final double figureHeight;
  final CoachFigureFade fade;

  static Size sizeFor(double figureHeight, CoachFigureFade fade) => Size(
        figureHeight * HomeCoachPose.maxFigureAspect,
        figureHeight * fade.end,
      );

  @override
  Widget build(BuildContext context) {
    return SizedBox.fromSize(
      size: sizeFor(figureHeight, fade),
      // 靜態漸層遮罩的 saveLayer 用 RepaintBoundary 隔離，首頁捲動幀不重付
      // 這層 offscreen 合成。
      child: RepaintBoundary(
        child: ShaderMask(
          blendMode: BlendMode.dstIn,
          shaderCallback: (bounds) => fade.shaderFor(bounds, boxEnd: fade.end),
          child: ClipRect(
            child: CoachPoseSwitcher(pose: pose, figureHeight: figureHeight),
          ),
        ),
      ),
    );
  }
}

/// 換姿勢：新圖解碼好才開始 200ms 交叉淡化，在那之前保留原圖；系統要求減少
/// 動態效果時直接切換。容器尺寸由外層人物框決定，切換期間不變。
class CoachPoseSwitcher extends StatefulWidget {
  const CoachPoseSwitcher({
    super.key,
    required this.pose,
    required this.figureHeight,
  });

  final HomeCoachPose pose;
  final double figureHeight;

  @override
  State<CoachPoseSwitcher> createState() => _CoachPoseSwitcherState();
}

class _CoachPoseSwitcherState extends State<CoachPoseSwitcher>
    with SingleTickerProviderStateMixin {
  late HomeCoachPose _shown = widget.pose;
  HomeCoachPose? _leaving;
  HomeCoachPose? _pending;
  ImageStream? _pendingStream;
  ImageStreamListener? _pendingListener;

  late final AnimationController _crossfade = AnimationController(
    vsync: this,
    duration: AppMotion.enter,
    value: 1,
  )..addStatusListener(_onCrossfadeStatus);
  late final CurvedAnimation _fadeIn = CurvedAnimation(
    parent: _crossfade,
    curve: AppMotion.easeOut,
  );
  late final Animation<double> _fadeOut = ReverseAnimation(_fadeIn);

  void _onCrossfadeStatus(AnimationStatus status) {
    if (status == AnimationStatus.completed && _leaving != null && mounted) {
      setState(() => _leaving = null);
    }
  }

  @override
  void didUpdateWidget(covariant CoachPoseSwitcher oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.pose != oldWidget.pose) _request(widget.pose);
  }

  void _request(HomeCoachPose pose) {
    _cancelPending();
    if (pose == _shown) return;
    _pending = pose;
    var readyNow = false;
    final listener = ImageStreamListener(
      (image, synchronousCall) {
        if (_pending != pose) return;
        if (synchronousCall) {
          // 已在快取：這次 build 直接換（didUpdateWidget 之後一定會 build）。
          readyNow = true;
          return;
        }
        if (!mounted) return;
        setState(() => _show(pose));
      },
      onError: (error, stackTrace) {
        // 新圖載不到就留在原姿勢，不閃空白。
        if (_pending == pose) _cancelPending();
      },
    );
    final stream = coachPoseImageProvider(
      pose,
      MediaQuery.devicePixelRatioOf(context),
    ).resolve(createLocalImageConfiguration(context));
    _pendingStream = stream;
    _pendingListener = listener;
    stream.addListener(listener);
    if (readyNow) _show(pose);
  }

  void _show(HomeCoachPose pose) {
    _cancelPending();
    if (pose == _shown) return;
    final reduceMotion = MediaQuery.maybeDisableAnimationsOf(context) ?? false;
    _leaving = reduceMotion ? null : _shown;
    _shown = pose;
    if (reduceMotion) {
      _crossfade.value = 1;
    } else {
      _crossfade.forward(from: 0);
    }
  }

  void _cancelPending() {
    final stream = _pendingStream;
    final listener = _pendingListener;
    if (stream != null && listener != null) stream.removeListener(listener);
    _pendingStream = null;
    _pendingListener = null;
    _pending = null;
  }

  @override
  void dispose() {
    _cancelPending();
    _fadeIn.dispose();
    _crossfade.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final leaving = _leaving;
    return Stack(
      fit: StackFit.expand,
      clipBehavior: Clip.none,
      children: [
        if (leaving != null)
          FadeTransition(
            key: ValueKey(leaving),
            opacity: _fadeOut,
            child: _PoseImage(pose: leaving, figureHeight: widget.figureHeight),
          ),
        FadeTransition(
          key: ValueKey(_shown),
          opacity: leaving == null ? kAlwaysCompleteAnimation : _fadeIn,
          child: _PoseImage(pose: _shown, figureHeight: widget.figureHeight),
        ),
      ],
    );
  }
}

/// 把姿勢圖的畫布放到人物框裡：人物（邊界框）頭頂貼齊框上緣、人物中心對齊
/// 框中線。畫布在框外的部分都是透明邊，交給外層 ClipRect 裁掉。
class _PoseImage extends StatelessWidget {
  const _PoseImage({required this.pose, required this.figureHeight});

  final HomeCoachPose pose;
  final double figureHeight;

  @override
  Widget build(BuildContext context) {
    final canvasHeight = figureHeight / pose.figureHeightFraction;
    final canvasWidth = canvasHeight * pose.aspectRatio;
    final boxWidth = figureHeight * HomeCoachPose.maxFigureAspect;
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Positioned(
          left: boxWidth / 2 - pose.figureCenterX * canvasWidth,
          top: -(1 - pose.figureHeightFraction) * canvasHeight,
          width: canvasWidth,
          height: canvasHeight,
          child: Image(
            key: ValueKey('home-coach-pose-${pose.name}'),
            image: coachPoseImageProvider(
              pose,
              MediaQuery.devicePixelRatioOf(context),
            ),
            fit: BoxFit.fill,
            filterQuality: FilterQuality.medium,
            gaplessPlayback: true,
            excludeFromSemantics: true,
          ),
        ),
      ],
    );
  }
}

/// 人物目前畫在哪裡。
enum CoachPlacement { hero, dock, flight }

/// 一個槽位（主視覺或頂欄）提供給交接層的位置資訊。
abstract class _CoachSlot {
  RenderBox? get figureBox;
  double get figureHeight;
}

@immutable
class _SlotFrame {
  const _SlotFrame(this.topLeft, this.figureHeight);

  final Offset topLeft;
  final double figureHeight;
}

/// Sydney 圖層的狀態：人物停在主視覺或頂欄，以及兩者之間的交接動畫。
///
/// 只能由 [HomeCoachStage] 建立。通知只用來觸發重畫，聽眾不得 rebuild。
class HomeCoachStageController extends ChangeNotifier {
  HomeCoachStageController._(TickerProvider vsync)
      : _dock = AnimationController(
          vsync: vsync,
          duration: AppMotion.state,
          value: 1,
        ) {
    _curve = CurvedAnimation(
      parent: _dock,
      curve: AppMotion.easeOut,
      reverseCurve: AppMotion.easeOut.flipped,
    );
    _dock.addListener(notifyListeners);
  }

  /// 0＝停在主視覺、1＝停在頂欄；交接時在兩者之間。
  final AnimationController _dock;
  late final CurvedAnimation _curve;

  _HeroSlotState? _hero;
  _DockSlotState? _dockSlot;
  bool _reduceMotion = false;
  bool _homeVisible = true;
  _SlotFrame? _lastHeroFrame;
  _SlotFrame? _lastDockFrame;

  bool get _restsAtHero => _hero != null && !_hero!.dockRequested;

  /// 交接中（只由交接層畫人物）。
  bool get isFlying => _dock.isAnimating;

  /// 人物目前畫在哪裡。
  CoachPlacement get placement {
    if (isFlying) return CoachPlacement.flight;
    return _hero != null && _dock.value == 0
        ? CoachPlacement.hero
        : CoachPlacement.dock;
  }

  /// 頂欄的停靠程度（0..1），頂欄底色跟著它淡入。
  double get dockAmount => _curve.value;

  bool _paints(CoachPlacement placement) => this.placement == placement;

  set _reduceMotionValue(bool value) => _reduceMotion = value;

  set _homeVisibleValue(bool value) {
    if (_homeVisible == value) return;
    _homeVisible = value;
    if (!value) _retarget(animate: false);
  }

  void _attachHero(_HeroSlotState slot) {
    _hero = slot;
    _retarget(animate: false);
  }

  void _detachHero(_HeroSlotState slot) {
    if (_hero != slot) return;
    _hero = null;
    _lastHeroFrame = null;
    _retarget(animate: false);
  }

  void _attachDock(_DockSlotState slot) {
    _dockSlot = slot;
    notifyListeners();
  }

  void _detachDock(_DockSlotState slot) {
    if (_dockSlot != slot) return;
    _dockSlot = null;
    _lastDockFrame = null;
    _retarget(animate: false);
  }

  /// 主視覺回報捲動狀態改變（頭頂快被頂欄遮住／又能完整露出）。
  void _heroDockRequestChanged() => _retarget(animate: true);

  void _retarget({required bool animate}) {
    final target = _restsAtHero ? 0.0 : 1.0;
    final canAnimate = animate &&
        !_reduceMotion &&
        _homeVisible &&
        _hero != null &&
        _dockSlot != null;
    if (!canAnimate) {
      // 直接定位（版面改變、分頁切走、減少動態效果）。setter 會通知重畫。
      _dock.value = target;
      return;
    }
    if (target == 1 && _dock.value < 1) {
      _dock.forward();
    } else if (target == 0 && _dock.value > 0) {
      _dock.reverse();
    }
    // forward/reverse 要到下一個 tick 才通知；先通知讓兩個槽在這一幀就讓位，
    // 由交接層接手。
    notifyListeners();
  }

  _SlotFrame? _frameOf(_CoachSlot? slot, RenderBox stage) {
    final box = slot?.figureBox;
    if (slot == null || box == null || !box.attached || !box.hasSize) {
      return null;
    }
    return _SlotFrame(
      box.localToGlobal(Offset.zero, ancestor: stage),
      slot.figureHeight,
    );
  }

  /// 交接層的變換：在 paint 階段讀兩個槽「這一幀」的位置，捲動中也不落後。
  Matrix4? _flightTransform(RenderBox stage, double referenceHeight) {
    final hero = _frameOf(_hero, stage) ?? _lastHeroFrame;
    final dock = _frameOf(_dockSlot, stage) ?? _lastDockFrame;
    _lastHeroFrame = hero;
    _lastDockFrame = dock;
    if (hero == null || dock == null) return null;
    final t = _curve.value;
    final topLeft = Offset.lerp(hero.topLeft, dock.topLeft, t)!;
    final scale =
        lerpDouble(hero.figureHeight, dock.figureHeight, t)! / referenceHeight;
    return Matrix4.diagonal3Values(scale, scale, 1)
      ..setTranslationRaw(topLeft.dx, topLeft.dy, 0);
  }

  CoachFigureFade get _flightFade => CoachFigureFade.lerp(
        CoachFigureFade.hero,
        CoachFigureFade.dock,
        _curve.value,
      );

  @override
  void dispose() {
    _dock.removeListener(notifyListeners);
    _curve.dispose();
    _dock.dispose();
    super.dispose();
  }
}

class _HomeCoachStageScope extends InheritedWidget {
  const _HomeCoachStageScope({
    required this.controller,
    required this.pose,
    required super.child,
  });

  final HomeCoachStageController controller;
  final HomeCoachPose pose;

  @override
  bool updateShouldNotify(_HomeCoachStageScope oldWidget) =>
      controller != oldWidget.controller || pose != oldWidget.pose;
}

/// 首頁 Sydney 的唯一人物圖層。包住 MainShell 的 Scaffold，讓交接中的人物
/// 能從捲動內容飛進頂欄。姿勢只由外層（`_MainShellState._coachPose`）決定。
class HomeCoachStage extends StatefulWidget {
  const HomeCoachStage({
    super.key,
    required this.pose,
    required this.child,
    this.homeVisible = true,
  });

  final HomeCoachPose pose;

  /// 首頁是目前分頁、而且沒有在切換分頁。不是的時候交接一律直接定位。
  final bool homeVisible;
  final Widget child;

  static HomeCoachStageController? maybeControllerOf(BuildContext context) =>
      context
          .dependOnInheritedWidgetOfExactType<_HomeCoachStageScope>()
          ?.controller;

  static HomeCoachPose? maybePoseOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_HomeCoachStageScope>()?.pose;

  @override
  State<HomeCoachStage> createState() => _HomeCoachStageState();
}

class _HomeCoachStageState extends State<HomeCoachStage>
    with SingleTickerProviderStateMixin {
  late final HomeCoachStageController _controller =
      HomeCoachStageController._(this);
  final GlobalKey _stackKey = GlobalKey(debugLabel: 'home-coach-stage');
  double? _precachedFor;

  @override
  void initState() {
    super.initState();
    _controller._homeVisibleValue = widget.homeVisible;
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _controller._reduceMotionValue = MediaQuery.disableAnimationsOf(context);
    final dpr = MediaQuery.devicePixelRatioOf(context);
    if (_precachedFor != dpr) {
      _precachedFor = dpr;
      // 先把四個姿勢解碼好：換姿勢時新圖馬上能顯示，不用等。
      for (final pose in HomeCoachPose.values) {
        precacheImage(
          coachPoseImageProvider(pose, dpr),
          context,
          onError: (error, stackTrace) {},
        );
      }
    }
  }

  @override
  void didUpdateWidget(covariant HomeCoachStage oldWidget) {
    super.didUpdateWidget(oldWidget);
    _controller._homeVisibleValue = widget.homeVisible;
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return _HomeCoachStageScope(
      controller: _controller,
      pose: widget.pose,
      child: Stack(
        key: _stackKey,
        fit: StackFit.expand,
        children: [
          widget.child,
          Positioned.fill(
            child: IgnorePointer(
              child: ExcludeSemantics(
                child: _CoachFlightLayer(
                  controller: _controller,
                  stageKey: _stackKey,
                  pose: widget.pose,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 交接層：只在交接中畫人物。版面固定用主視覺尺寸排一次，位置與縮放在
/// paint 階段用變換套上，下緣淡出也在 paint 階段跟著進度換。
class _CoachFlightLayer extends StatelessWidget {
  const _CoachFlightLayer({
    required this.controller,
    required this.stageKey,
    required this.pose,
  });

  final HomeCoachStageController controller;
  final GlobalKey stageKey;
  final HomeCoachPose pose;

  static const double _referenceHeight = kHomeCoachHeroFigureHeight;

  @override
  Widget build(BuildContext context) {
    final size =
        CoachFigureView.sizeFor(_referenceHeight, CoachFigureFade.hero);
    return Flow(
      delegate: _CoachFlightDelegate(
        controller: controller,
        stageKey: stageKey,
        childSize: size,
      ),
      children: [
        ShaderMask(
          blendMode: BlendMode.dstIn,
          shaderCallback: (bounds) => controller._flightFade
              .shaderFor(bounds, boxEnd: CoachFigureFade.hero.end),
          child: ClipRect(
            child: RepaintBoundary(
              child: CoachPoseSwitcher(
                pose: pose,
                figureHeight: _referenceHeight,
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _CoachFlightDelegate extends FlowDelegate {
  _CoachFlightDelegate({
    required this.controller,
    required this.stageKey,
    required this.childSize,
  }) : super(repaint: controller);

  final HomeCoachStageController controller;
  final GlobalKey stageKey;
  final Size childSize;

  @override
  BoxConstraints getConstraintsForChild(int i, BoxConstraints constraints) =>
      BoxConstraints.tight(childSize);

  @override
  void paintChildren(FlowPaintingContext context) {
    if (!controller._paints(CoachPlacement.flight)) return;
    final stage = stageKey.currentContext?.findRenderObject();
    if (stage is! RenderBox || !stage.hasSize) return;
    final transform =
        controller._flightTransform(stage, _CoachFlightLayer._referenceHeight);
    if (transform == null) return;
    context.paintChild(0, transform: transform);
  }

  @override
  bool shouldRepaint(_CoachFlightDelegate oldDelegate) =>
      controller != oldDelegate.controller ||
      stageKey != oldDelegate.stageKey ||
      childSize != oldDelegate.childSize;

  @override
  bool shouldRelayout(_CoachFlightDelegate oldDelegate) =>
      childSize != oldDelegate.childSize;
}

/// 只在人物停在 [placement] 時才畫（與朗讀）子樹；不攔點擊。
class _CoachPaintGate extends SingleChildRenderObjectWidget {
  const _CoachPaintGate({
    super.key,
    required this.controller,
    required this.placement,
    super.child,
  });

  final HomeCoachStageController? controller;
  final CoachPlacement placement;

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderCoachPaintGate(controller, placement);

  @override
  void updateRenderObject(
    BuildContext context,
    _RenderCoachPaintGate renderObject,
  ) {
    renderObject
      ..controller = controller
      ..placement = placement;
  }
}

class _RenderCoachPaintGate extends RenderProxyBox {
  _RenderCoachPaintGate(this._controller, this._placement);

  HomeCoachStageController? _controller;
  CoachPlacement _placement;
  bool? _lastVisible;

  set controller(HomeCoachStageController? value) {
    if (value == _controller) return;
    if (attached) _controller?.removeListener(_onStageChanged);
    _controller = value;
    if (attached) _controller?.addListener(_onStageChanged);
    _onStageChanged();
  }

  set placement(CoachPlacement value) {
    if (value == _placement) return;
    _placement = value;
    _onStageChanged();
  }

  /// 沒有 Sydney 圖層（例如單獨測首頁）時，主視覺槽自己畫、頂欄槽不畫。
  bool get _visible =>
      _controller?._paints(_placement) ?? _placement == CoachPlacement.hero;

  void _onStageChanged() {
    if (_visible == _lastVisible) return;
    markNeedsPaint();
    markNeedsSemanticsUpdate();
  }

  @override
  void attach(PipelineOwner owner) {
    super.attach(owner);
    _controller?.addListener(_onStageChanged);
  }

  @override
  void detach() {
    _controller?.removeListener(_onStageChanged);
    super.detach();
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    final visible = _visible;
    _lastVisible = visible;
    if (visible) super.paint(context, offset);
  }

  @override
  bool hitTest(BoxHitTestResult result, {required Offset position}) => false;

  @override
  void visitChildrenForSemantics(RenderObjectVisitor visitor) {
    if (_visible) super.visitChildrenForSemantics(visitor);
  }
}

/// 主視覺卡裡 Sydney 的位置。放在卡片 Stack 裡、「分析聊天」按鈕之下
/// （Positioned.fill），座標以卡片左上為原點。
///
/// [dockRequested] 為 true 表示頭頂快被頂欄遮住，人物要移進頂欄；變回 false
/// 時再飛回來放大。
class HomeCoachHeroSlot extends StatefulWidget {
  const HomeCoachHeroSlot({
    super.key,
    required this.pose,
    required this.figureHeight,
    required this.centerX,
    this.headTop = kHomeCoachHeroHeadTop,
    this.dockRequested,
  });

  /// 沒有 Sydney 圖層時用的姿勢；有圖層時一律跟圖層同一個姿勢。
  final HomeCoachPose pose;
  final double figureHeight;
  final double centerX;
  final double headTop;
  final ValueListenable<bool>? dockRequested;

  @override
  State<HomeCoachHeroSlot> createState() => _HeroSlotState();
}

class _HeroSlotState extends State<HomeCoachHeroSlot> implements _CoachSlot {
  final GlobalKey _figureKey = GlobalKey(debugLabel: 'home-coach-hero');
  HomeCoachStageController? _controller;

  bool get dockRequested => widget.dockRequested?.value ?? false;

  @override
  RenderBox? get figureBox =>
      _figureKey.currentContext?.findRenderObject() as RenderBox?;

  @override
  double get figureHeight => widget.figureHeight;

  @override
  void initState() {
    super.initState();
    widget.dockRequested?.addListener(_onDockRequestChanged);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final next = HomeCoachStage.maybeControllerOf(context);
    if (next == _controller) return;
    _controller?._detachHero(this);
    _controller = next;
    _controller?._attachHero(this);
  }

  @override
  void didUpdateWidget(covariant HomeCoachHeroSlot oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.dockRequested != widget.dockRequested) {
      oldWidget.dockRequested?.removeListener(_onDockRequestChanged);
      widget.dockRequested?.addListener(_onDockRequestChanged);
      _controller?._retarget(animate: false);
    }
  }

  void _onDockRequestChanged() => _controller?._heroDockRequestChanged();

  @override
  void dispose() {
    widget.dockRequested?.removeListener(_onDockRequestChanged);
    _controller?._detachHero(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pose = HomeCoachStage.maybePoseOf(context) ?? widget.pose;
    final size =
        CoachFigureView.sizeFor(widget.figureHeight, CoachFigureFade.hero);
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Positioned(
          left: widget.centerX - size.width / 2,
          top: widget.headTop,
          width: size.width,
          height: size.height,
          child: _CoachPaintGate(
            key: _figureKey,
            controller: _controller,
            placement: CoachPlacement.hero,
            child: Semantics(
              image: true,
              label: _kCoachSemanticsLabel,
              child: CoachFigureView(
                pose: pose,
                figureHeight: widget.figureHeight,
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// 固定頂欄裡 Sydney 的位置（64 × 60，在設定鈕左側）。只在首頁顯示人物，
/// 由 MainShell 依分頁淡入淡出。
class HomeCoachDockSlot extends StatefulWidget {
  const HomeCoachDockSlot({super.key});

  @override
  State<HomeCoachDockSlot> createState() => _DockSlotState();
}

class _DockSlotState extends State<HomeCoachDockSlot> implements _CoachSlot {
  final GlobalKey _figureKey = GlobalKey(debugLabel: 'home-coach-dock');
  HomeCoachStageController? _controller;

  @override
  RenderBox? get figureBox =>
      _figureKey.currentContext?.findRenderObject() as RenderBox?;

  @override
  double get figureHeight => kHomeCoachDockFigureHeight;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final next = HomeCoachStage.maybeControllerOf(context);
    if (next == _controller) return;
    _controller?._detachDock(this);
    _controller = next;
    _controller?._attachDock(this);
  }

  @override
  void dispose() {
    _controller?._detachDock(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pose = HomeCoachStage.maybePoseOf(context) ?? HomeCoachPose.greeting;
    final size = CoachFigureView.sizeFor(
      kHomeCoachDockFigureHeight,
      CoachFigureFade.dock,
    );
    return SizedBox.fromSize(
      size: kHomeCoachDockSize,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          Positioned(
            left: (kHomeCoachDockSize.width - size.width) / 2,
            top: kHomeCoachDockHeadTop,
            width: size.width,
            height: size.height,
            child: _CoachPaintGate(
              key: _figureKey,
              controller: _controller,
              placement: CoachPlacement.dock,
              child: Semantics(
                image: true,
                label: _kCoachSemanticsLabel,
                child: CoachFigureView(
                  pose: pose,
                  figureHeight: kHomeCoachDockFigureHeight,
                  fade: CoachFigureFade.dock,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 人物停在頂欄時頂欄的底色與下緣細線，跟著停靠程度淡入。
class HomeCoachDockBand extends StatelessWidget {
  const HomeCoachDockBand({super.key});

  @override
  Widget build(BuildContext context) {
    final controller = HomeCoachStage.maybeControllerOf(context);
    if (controller == null) return const SizedBox.expand();
    return CustomPaint(
      painter: _DockBandPainter(controller),
      child: const SizedBox.expand(),
    );
  }
}

class _DockBandPainter extends CustomPainter {
  _DockBandPainter(this.controller) : super(repaint: controller);

  final HomeCoachStageController controller;

  @override
  void paint(Canvas canvas, Size size) {
    final amount = controller.dockAmount.clamp(0.0, 1.0);
    if (amount <= 0) return;
    canvas.drawRect(
      Offset.zero & size,
      Paint()..color = AppColors.brandSurface.withValues(alpha: 0.72 * amount),
    );
    canvas.drawRect(
      Rect.fromLTWH(0, size.height - 1, size.width, 1),
      Paint()..color = Colors.white.withValues(alpha: 0.08 * amount),
    );
  }

  @override
  bool shouldRepaint(_DockBandPainter oldDelegate) =>
      oldDelegate.controller != controller;
}

/// 測試用：目前人物畫在哪裡（沒有 Sydney 圖層時為 null）。
@visibleForTesting
CoachPlacement? debugHomeCoachPlacement(BuildContext context) => context
    .getInheritedWidgetOfExactType<_HomeCoachStageScope>()
    ?.controller
    .placement;
