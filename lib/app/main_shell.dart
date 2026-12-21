// lib/app/main_shell.dart
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../core/services/app_haptics.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_motion.dart';
import '../core/theme/app_typography.dart';
import '../shared/widgets/brand/brand_kit.dart';
import '../shared/widgets/pressable_scale.dart';
import '../features/onboarding/presentation/widgets/onboarding_handoff_applier.dart';
import '../features/partner/presentation/screens/partner_list_screen.dart';
import '../features/partner/presentation/widgets/home_coach_presence.dart';
import '../features/partner/presentation/widgets/home_coach_stage.dart';
import '../features/report/presentation/screens/my_report_screen.dart';
import '../features/learning/presentation/screens/learning_screen.dart';

/// 首頁 v1.1 固定頂欄高度（另加系統安全區）。
const double homeTopBarHeight = 60;

/// 測試／截圖用的分頁內容替身：收到分頁序號與目前姿勢。
typedef MainShellTabBuilder = Widget Function(
  BuildContext context,
  int index,
  HomeCoachPose coachPose,
);

class MainShell extends StatefulWidget {
  const MainShell({
    super.key,
    this.initialTabIndex = 0,
    this.routeTab,
    this.random,
    this.tabBuilder,
  });

  final int initialTabIndex;
  final String? routeTab;

  /// 姿勢抽選用的亂數。只給測試注入固定序列；正式環境不傳。
  final Random? random;

  /// 只給測試／截圖替換分頁內容（正式的報告、學習分頁會碰 Hive）。
  final MainShellTabBuilder? tabBuilder;

  static int tabIndexFromRoute(String? tab) {
    switch (tab) {
      case 'report':
      case 'reports':
        return 1;
      case 'learn':
      case 'learning':
        return 2;
      case 'home':
      default:
        return 0;
    }
  }

  static String tabRouteFromIndex(int index) {
    switch (index) {
      case 1:
        return 'report';
      case 2:
        return 'learning';
      case 0:
      default:
        return 'home';
    }
  }

  @override
  State<MainShell> createState() => _MainShellState();
}

class _MainShellState extends State<MainShell>
    with SingleTickerProviderStateMixin {
  late final Random _coachRandom = widget.random ?? Random();
  late int _currentIndex = _normalizeTabIndex(widget.initialTabIndex);

  /// 首頁 Sydney 姿勢的唯一來源：主視覺、頂欄與交接層都用這一個。
  late HomeCoachPose _coachPose = HomeCoachPoseRules.initial(_coachRandom);

  /// fade-through：Phase A（0→0.3＝90ms）舊頁淡出、換 index，
  /// Phase B（0.3→1＝210ms）新頁淡入＋scale 0.92→1。value 1＝靜止完整顯示。
  late final AnimationController _tabTransition = AnimationController(
    vsync: this,
    duration: AppMotion.tabTransition,
    value: 1,
  )..addListener(_onTabTransitionTick);
  int? _pendingIndex;

  /// 動畫中再切時 Phase A 從當下 opacity 出發，不閃白。
  double _fadeFrom = 1.0;

  static const double _swapPoint = 0.3;

  void _onTabTransitionTick() {
    final pending = _pendingIndex;
    if (pending == null || _tabTransition.value < _swapPoint) return;
    setState(() {
      _updateCurrentTab(pending);
      _pendingIndex = null;
    });
  }

  double get _tabOpacity {
    final t = _tabTransition.value;
    if (_pendingIndex != null) {
      final out = (t / _swapPoint).clamp(0.0, 1.0);
      return _fadeFrom * (1 - Curves.easeOut.transform(out));
    }
    final inn = ((t - _swapPoint) / (1 - _swapPoint)).clamp(0.0, 1.0);
    return AppMotion.easeOut.transform(inn);
  }

  double get _tabScale {
    if (_pendingIndex != null) return 1.0;
    final inn = ((_tabTransition.value - _swapPoint) / (1 - _swapPoint))
        .clamp(0.0, 1.0);
    return 0.92 + 0.08 * AppMotion.easeOut.transform(inn);
  }

  @override
  void dispose() {
    _tabTransition.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(covariant MainShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    final nextIndex = _normalizeTabIndex(widget.initialTabIndex);
    final routeTabChanged = oldWidget.routeTab != widget.routeTab;
    // fade-through 進行中且目標一致時交給動畫換 index，避免 context.go 觸發的
    // rebuild 把轉場打斷成硬切。
    if (routeTabChanged &&
        _currentIndex != nextIndex &&
        _pendingIndex != nextIndex) {
      setState(() {
        _pendingIndex = null;
        _tabTransition.value = 1;
        _updateCurrentTab(nextIndex);
      });
    }
  }

  int _normalizeTabIndex(int index) => index.clamp(0, 2);

  /// 首頁內容目前的不透明度（分頁 fade-through 中跟著淡入淡出）。頂欄裡的
  /// Sydney 不在分頁內容裡，要用這個值自己跟著淡。
  double get _homeOpacity {
    if (_currentIndex != 0) return 0;
    final animating = _tabTransition.isAnimating || _pendingIndex != null;
    return animating ? _tabOpacity : 1.0;
  }

  /// 首頁是目前分頁、也沒有正要切走。切走時 Sydney 直接定位，不做交接動畫。
  bool get _homeSettled => _currentIndex == 0 && _pendingIndex == null;

  @override
  Widget build(BuildContext context) {
    return BrandPageBackground(
      child: HomeCoachStage(
        pose: _coachPose,
        homeVisible: _homeSettled,
        child: Scaffold(
          backgroundColor: Colors.transparent,
          appBar: PreferredSize(
            preferredSize: const Size.fromHeight(homeTopBarHeight),
            child: _buildTopBar(context),
          ),
          body: Stack(
            children: [
              // 登入前完成 onboarding 的暫存交接（種問卷目標＋推第 1 頁選的目的地）；
              // 平常沒有暫存＝no-op。
              const OnboardingHandoffApplier(),
              AnimatedBuilder(
                animation: _tabTransition,
                builder: (context, child) {
                  final animating =
                      _tabTransition.isAnimating || _pendingIndex != null;
                  return Opacity(
                    opacity: animating ? _tabOpacity : 1.0,
                    child: Transform.scale(
                      scale: animating ? _tabScale : 1.0,
                      child: child,
                    ),
                  );
                },
                // IndexedStack 不會替隱藏 child 關 ticker，各 child 包 TickerMode
                // 讓背景 tab 的環境動畫真正停下（品牌元件內已有對應閘門）。
                child: IndexedStack(
                  index: _currentIndex,
                  children: [
                    for (var i = 0; i < 3; i++)
                      TickerMode(
                        enabled: _currentIndex == i,
                        child: _buildTab(context, i),
                      ),
                  ],
                ),
              ),
            ],
          ),
          bottomNavigationBar: _buildBottomNav(),
        ),
      ),
    );
  }

  Widget _buildTab(BuildContext context, int index) {
    final override = widget.tabBuilder;
    if (override != null) return override(context, index, _coachPose);
    switch (index) {
      case 1:
        return const MyReportScreen();
      case 2:
        return const LearningScreen();
      case 0:
      default:
        return PartnerListScreen(coachPose: _coachPose);
    }
  }

  /// 固定頂欄：品牌字在左、設定在右，各留 20；首頁時 Sydney 停在設定鈕左側
  /// 12pt 的 64 × 60 人物區。換掉 AppBar 後自己帶狀態列樣式（深底亮字）。
  Widget _buildTopBar(BuildContext context) {
    final topInset = MediaQuery.paddingOf(context).top;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: const SystemUiOverlayStyle(
        statusBarColor: Colors.transparent,
        statusBarBrightness: Brightness.dark,
        statusBarIconBrightness: Brightness.light,
      ),
      child: Padding(
        padding: EdgeInsets.only(top: topInset),
        child: SizedBox(
          height: homeTopBarHeight,
          child: Stack(
            children: [
              Positioned.fill(
                child: AnimatedBuilder(
                  animation: _tabTransition,
                  builder: (context, child) =>
                      Opacity(opacity: _homeOpacity, child: child),
                  child: const HomeCoachDockBand(),
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 20),
                child: Row(
                  children: [
                    Expanded(
                      child: Align(
                        alignment: Alignment.centerLeft,
                        child: _buildWordmark(context),
                      ),
                    ),
                    AnimatedBuilder(
                      animation: _tabTransition,
                      builder: (context, child) =>
                          Opacity(opacity: _homeOpacity, child: child),
                      child: const HomeCoachDockSlot(),
                    ),
                    const SizedBox(width: 12),
                    // 夥伴稿：齒輪帶一圈深灰底，跟 wordmark 分層、也把點擊區畫出來。
                    IconButton(
                      icon: const Icon(Icons.settings_rounded, size: 20),
                      tooltip: '設定',
                      constraints:
                          const BoxConstraints.tightFor(width: 44, height: 44),
                      padding: EdgeInsets.zero,
                      style: IconButton.styleFrom(
                        backgroundColor: Colors.white.withValues(alpha: 0.08),
                        foregroundColor: AppColors.onBackgroundPrimary,
                        shape: const CircleBorder(),
                        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      ),
                      onPressed:
                          AppHaptics.onPress(() => context.push('/settings')),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildWordmark(BuildContext context) {
    // 品牌字是 logo：字級最多放大到 1.2，避免大字級把 60pt 頂欄撐破。
    return MediaQuery.withClampedTextScaling(
      maxScaleFactor: 1.2,
      child: Semantics(
        header: true,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Flexible(
              child: Text(
                'VibeSync',
                maxLines: 1,
                overflow: TextOverflow.fade,
                softWrap: false,
                style: AppTypography.headlineMedium.copyWith(
                  color: AppColors.onBackgroundPrimary,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
            const SizedBox(width: 6),
            Container(
              width: 7,
              height: 7,
              margin: const EdgeInsets.only(top: 12),
              decoration: const BoxDecoration(
                color: AppColors.ctaStart,
                shape: BoxShape.circle,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildBottomNav() {
    return Container(
      decoration: BoxDecoration(
        color: AppColors.brandInk.withValues(alpha: 0.94),
        border: Border(
          top: BorderSide(
            color: Colors.white.withValues(alpha: 0.08),
          ),
        ),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.22),
            blurRadius: 28,
            offset: const Offset(0, -10),
          ),
        ],
      ),
      padding: const EdgeInsets.only(top: 8, bottom: 8),
      child: SafeArea(
        top: false,
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceEvenly,
          children: [
            _buildNavItem(0, Icons.home_outlined, Icons.home, '首頁'),
            _buildNavItem(1, Icons.bar_chart_outlined, Icons.bar_chart, '報告'),
            _buildNavItem(2, Icons.menu_book_outlined, Icons.menu_book, '學習'),
          ],
        ),
      ),
    );
  }

  Widget _buildNavItem(
    int index,
    IconData icon,
    IconData activeIcon,
    String label,
  ) {
    final isSelected = _currentIndex == index;
    final color =
        isSelected ? AppColors.ctaStart : Colors.white.withValues(alpha: 0.62);

    return Semantics(
      selected: isSelected,
      button: true,
      label: label,
      child: PressableScale(
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () => _selectTab(index),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minWidth: 72, minHeight: 44),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    isSelected ? activeIcon : icon,
                    color: color,
                    size: 22,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    label,
                    style: AppTypography.labelMedium.copyWith(
                      color: color,
                      fontWeight:
                          isSelected ? FontWeight.w700 : FontWeight.w500,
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

  void _selectTab(int index) {
    final nextIndex = _normalizeTabIndex(index);
    if (_currentIndex != nextIndex || _pendingIndex != null) {
      final reduceMotion =
          MediaQuery.maybeOf(context)?.disableAnimations ?? false;
      if (reduceMotion) {
        setState(() {
          _pendingIndex = null;
          _tabTransition.value = 1;
          _updateCurrentTab(nextIndex);
        });
      } else if (_pendingIndex != null) {
        // Phase A 進行中再點：換目標即可，淡出照走、換到最新 index。
        _pendingIndex = nextIndex;
      } else {
        _fadeFrom = _tabOpacity;
        _pendingIndex = nextIndex;
        _tabTransition.forward(from: 0);
      }
    }
    context.go('/?tab=${MainShell.tabRouteFromIndex(nextIndex)}');
  }

  void _updateCurrentTab(int nextIndex) {
    // 只有真的從「報告」或「學習」回到首頁才抽一次；再按首頁、在首頁內
    // 來回點不抽（規則見 HomeCoachPoseRules）。
    if (nextIndex == 0 && _currentIndex != 0) {
      _coachPose = HomeCoachPoseRules.onReturnHome(_coachPose, _coachRandom);
    }
    _currentIndex = nextIndex;
  }
}
