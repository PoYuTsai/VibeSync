// 角色圖鑑（gacha Collection）：陪練女孩的收藏頁。
//
// 稀有度每卡獨立（鏡像 server 真相源）；抽中機率由 server 加權（SR 10%／R 30%／
// N 60%），本頁只負責呈現（邊框／badge／星等），不影響扣費。解鎖集合來自
// practiceCollectionProvider（server 的翻牌事件為唯一真相源），翻牌成功即時 +1。
import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart' show HitTestResult;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/constants/app_constants.dart';
import '../../../../core/services/app_haptics.dart';
import '../../../../core/services/funnel_tracker.dart';
import '../../../../core/services/supabase_service.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../subscription/data/providers/subscription_providers.dart';
import '../../../subscription/presentation/paywall_entry.dart';
import '../../../subscription/presentation/quota_copy.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_guide_providers.dart';
import '../../data/services/practice_chat_api_service.dart'
    show practiceFreeTrialLine;
import '../../data/services/practice_data_gate.dart';
import '../../domain/entities/practice_draw_odds.dart';
import '../../domain/entities/practice_girl_catalog.dart';
import '../../domain/entities/practice_girl_profile.dart';
import '../../domain/entities/practice_girl_rarity.dart';
import '../../domain/practice_guide_policy.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../../../shared/widgets/pressable_scale.dart';
import '../widgets/practice_collection_card_guide.dart';
import '../widgets/practice_collection_guides.dart';
import '../widgets/practice_data_gate_view.dart';
import '../widgets/practice_draw_ceremony.dart';
import '../widgets/practice_rarity_style.dart';
import '../widgets/practice_reveal_theme.dart';

/// 新卡那一格的發光長度（亮起→停留→淡出）。由儀式收卡的光球落位那一刻起跑，
/// 不再固定等一段時間（V3 停多久由使用者決定）。
@visibleForTesting
const Duration kCollectionHighlightGlow = Duration(milliseconds: 1500);

/// 首抽還在發的時候按翻牌，最多等它這麼久；逾時就照常送出、由 server 裁決（首抽之後
/// 才到時，補水會解除 402 的鎖）。
@visibleForTesting
const Duration kFirstDrawGrantWait = Duration(seconds: 10);

/// 進場發首抽前等方案讀完的上限；超過就當方案沒確認、不發（翻牌照舊由 server 裁決）。
const Duration kFirstDrawPlanWait = Duration(seconds: 10);

/// 額度補水還在路上（剛進頁，或剛買、升級方案）的時候按翻牌，最多等它這麼久；逾時就
/// 不再等，用手上的數字照舊判斷。
@visibleForTesting
const Duration kDrawQuotaRefreshWait = Duration(seconds: 5);

/// 方案換了、等過補水還是沒確認這一窗的翻牌額度時（逾時、失敗）的提示：不拿換方案前的
/// 數字翻，請他再按一次。
@visibleForTesting
const String kDrawQuotaUnconfirmedMessage = '翻牌次數還在更新，請稍後再按一次。';

/// 圖鑑讀不到、首抽的資格還沒確認時按翻牌的提示：先不送，請他先讓圖鑑讀到（狀態列的
/// 「重試」在翻牌鈕下面）。讀到之後會補發首抽，再按就翻得到（#143 主審第 2 輪 P2）。
/// 現在帳號的收藏讀不到、還不知道收了幾張時（付費帳號也一樣）按翻牌，也是這一句（#186 第 7 件主審第 1 輪）。
@visibleForTesting
const String kFirstDrawCollectionUnconfirmedMessage =
    '圖鑑還沒讀到，先按下面的「重試」，讀到之後再翻牌。';

/// 按翻牌時現在帳號的收藏還在讀（第一次讀取、換了帳號新帳號的還沒讀到），最多等它這麼久；逾時就不送，請他稍後
/// 再按（[kDrawCollectionLoadingMessage]）。還不知道收了幾張，不能判斷集滿、不能算扣額度確認窗上的機率
/// （#186 第 7 件主審第 1 輪 P1、P2）。
@visibleForTesting
const Duration kDrawCollectionWait = Duration(seconds: 5);

/// 等過了，現在帳號的收藏還在讀時的提示（狀態列這時只說「正在讀取你的收藏…」，沒有「重試」可按）。
@visibleForTesting
const String kDrawCollectionLoadingMessage = '圖鑑正在讀取，請稍後再翻牌。';

/// 同上，但狀態列上沒有「重試」可按（帶著上次的收藏重新讀取時整條不畫）：只請他等一下
/// （#143 主審第 3 輪 P3）。
@visibleForTesting
const String kFirstDrawCollectionReloadingMessage = '圖鑑正在重新讀取，請稍後再翻牌。';

/// 按翻牌時讀不到這個帳號的練習進度：翻到的新角色是不是第一局（固定一般難度、新手模式）要看它，所以先不翻、
/// 不花掉那一次。
@visibleForTesting
const String kDrawAccountUnknownMessage = '現在讀不到你的練習進度，請確認網路後再翻牌。';

/// 發光時間軸（0→1）映強度：前 8%（約 120 ms）快速亮起，接住光球落位那一下 →
/// 停留到 40% → 淡出，收尾歸 0 不殘留。
@visibleForTesting
double collectionHighlightIntensityAt(double t) {
  final g = t.clamp(0.0, 1.0);
  if (g < 0.08) return g / 0.08;
  if (g < 0.4) return 1;
  return (1 - (g - 0.4) / 0.6).clamp(0.0, 1.0);
}

/// 鎖卡剪影：灰階×0.07 近全黑，只留人形輪廓隱約可辨。
const List<double> _silhouetteMatrix = <double>[
  0.0149, 0.0501, 0.0051, 0, 0, //
  0.0149, 0.0501, 0.0051, 0, 0, //
  0.0149, 0.0501, 0.0051, 0, 0, //
  0, 0, 0, 1, 0, //
];

class PracticeCollectionScreen extends ConsumerStatefulWidget {
  const PracticeCollectionScreen({
    super.key,
    this.showOnboardingGuide = false,
  });

  /// onboarding 登入後落地引導（2026-11-23 起三條路徑都來這）：Sydney 泡泡指向翻牌鈕。
  /// 只由 `/practice-collection?guide=1` 帶進來（onboarding 一生只完成一次，
  /// 查詢參數天然只出現那一次），其他入口一律 false，不需要持久化旗標。
  final bool showOnboardingGuide;

  @override
  ConsumerState<PracticeCollectionScreen> createState() =>
      _PracticeCollectionScreenState();
}

class _PracticeCollectionScreenState
    extends ConsumerState<PracticeCollectionScreen>
    with TickerProviderStateMixin {
  /// 09（Sydney 指向翻牌鈕）還在不在。點暗掉的背景、讀屏關閉只收起它（手指點對話框或 Sydney
  /// 不做事，PR #244 確認）；點真的翻牌鈕在同一下收起並照原樣翻牌一次（規格 v2.1 §4.2）。
  /// 收起就不重現。
  late bool _guideVisible = widget.showOnboardingGuide;

  /// 09 要讓出來的那顆真翻牌鈕：引導層量它的位置，只在它外面攔點擊。
  final GlobalKey _drawButtonAnchorKey = GlobalKey();

  /// 圖鑑的捲動區：引導指著的元件要整個落在這裡面才算看得到。
  final GlobalKey _scrollViewportKey = GlobalKey();

  /// 14：這次引導的第一筆成功抽卡走到哪（規格 v2.1 §5.2）。跟 09 的 [_guideVisible] 分開記：
  /// 09 收起與否不影響 14，14 只看這一筆抽卡。
  late final CollectionCardGuideTracker _cardGuide =
      CollectionCardGuideTracker(enabled: widget.showOnboardingGuide);

  /// 14 那一筆抽卡結果的顯示名稱（提示文案用）。
  String _cardGuideName = '';

  /// 14 指著的那張卡的定位點：獨立於收卡亮框的 [_highlightCardKey]，亮框跑完照樣量得到。
  final GlobalKey _cardGuideAnchorKey = GlobalKey();

  /// 14 那張卡現在完整在畫面上、提示正指著它；捲走或被篩掉時為 false（框與箭頭先撤）。
  bool _cardGuideExposed = false;

  /// 14 的檢查已經排在這一幀結束時。
  bool _cardGuideCheckScheduled = false;

  /// 14 點卡之後正在開的那一位：連點不再推第二次，返回或失敗才放開。
  String? _cardGuideOpeningId;

  /// null＝全部；否則只顯示該稀有度。
  PracticeGirlRarity? _filter;

  @override
  void initState() {
    super.initState();
    // 額度列 v2：進場唯讀補水本窗翻牌額度（跨 session 也準確）。fail-quiet
    // 在 controller 內；post-frame 才 read＝避開 initState 期碰 provider。
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _refreshDrawQuotaIfDataReady();
      _startFirstDrawGrant();
    });
  }

  /// 練習室資料關卡放行了才跟伺服器重抓額度列：沒放行時不建聊天控制器，放行之後由 build 裡的監聽補抓
  /// （#176 主審第 1 輪）。
  void _refreshDrawQuotaIfDataReady() {
    if (!ref.read(practiceDataGateProvider).access.isReady) return;
    unawaited(
      ref
          .read(practiceChatControllerProvider.notifier)
          .refreshDrawQuotaStatus(),
    );
  }

  /// 進場發首抽還在路上（付費帳號、已有角色時馬上就結束）；結束就清掉。
  Future<void>? _firstDrawGrant;

  /// 圖鑑讀不到、首抽先沒發時，等圖鑑之後讀成功再試一次的監聽（#143 主審 P2）。還在等
  /// （不是 null）＝首抽的資格還沒確認；翻牌要不要先擋見 [_firstDrawBlockedByCollection]。
  ProviderSubscription<AsyncValue<PracticeCollection>>? _collectionRecovery;

  /// 跑一次發首抽，並記在 [_firstDrawGrant]：翻牌鈕在它結束之前會先等。
  void _startFirstDrawGrant() {
    final grant = _maybeGrantFirstDraw();
    _firstDrawGrant = grant;
    unawaited(grant.whenComplete(() {
      // 只清自己這一次：圖鑑恢復後的那一次可能已經接手。
      if (identical(_firstDrawGrant, grant)) _firstDrawGrant = null;
    }));
  }

  /// 圖鑑讀不到（逾時、連不上）時首抽先不發；等它之後讀成功（按狀態列的重試、或重建
  /// 成功），再走一次同樣的檢查（帳號沒換、確定是 Free、圖鑑是空的）。圖鑑加了 15 秒
  /// 的 timeout 之後，慢一點的那次不會晚點成功了，不補這一步，這一頁裡就發不到首抽，
  /// 按翻牌會直接進付費頁（#143 主審 P2）。伺服器那邊冪等，多試一次也不會多發。監聽
  /// 還在等的時候，翻牌要不要先擋見 [_firstDrawBlockedByCollection]。
  void _retryFirstDrawWhenCollectionLoads() {
    _collectionRecovery?.close();
    _collectionRecovery = ref.listenManual<AsyncValue<PracticeCollection>>(
      practiceCurrentCollectionProvider,
      (_, next) {
        if (next.isLoading || next.hasError || !next.hasValue) return;
        _collectionRecovery?.close();
        _collectionRecovery = null;
        if (mounted) _startFirstDrawGrant();
      },
    );
  }

  /// 按了翻牌、正在等首抽發完：翻牌鈕轉圈、先不送出（Codex 主審第 1 輪 P2）。
  bool _waitingForFirstDrawGrant = false;

  /// 按了翻牌、正在等額度補水回來：翻牌鈕轉圈、先不判斷（2026-10-30 dogfood）。
  bool _waitingForDrawQuotaRefresh = false;

  /// 按了翻牌（或伺服器回 409 要先同意）、正在等現在帳號的收藏讀到：翻牌鈕轉圈、先不判斷集滿、不開扣額度確認窗
  /// （#186 第 7 件主審第 1 輪 P1、P2）。
  bool _waitingForCollection = false;

  /// 要送出翻牌了、正在讀這個帳號的練習進度（[_sendDraw]）：翻牌鈕轉圈。
  bool _waitingForAccount = false;

  /// 沒對象的新用戶不能一按翻牌就撞付費頁（Onboarding 第 1 步，決策 C，Eric
  /// 2026-10-27）：免費帳號走進練習室、圖鑑一張都沒有，就先把那一次免費翻牌發給他。
  /// onboarding、首頁、學習頁、起步清單四個入口都走到這一頁，所以發在這裡。
  /// 伺服器一人一列、重呼冪等（`grant_onboarding_draw_bonus`），發過再呼叫也不會多。
  /// 發成功才重新補水額度列（「免費首抽 剩 1 次」）；任何失敗都吞掉、不擋畫面，
  /// 按翻牌照舊走 402 → 付費頁。
  ///
  /// 方案還在讀（換機、RevenueCat 與訂閱資料還沒回來）時的 Free 不算數：等方案讀完、
  /// 沒有錯誤、確定是 Free、帳號沒換，才發（PR #123 Codex 主審 P2：付費帳號不能在
  /// 方案確認前就拿到起步贈抽）。等太久就不發。
  Future<void> _maybeGrantFirstDraw() async {
    try {
      final accountId = SupabaseService.currentUser?.id;
      if (!await _confirmedFreeUser()) return;
      // 圖鑑還在讀時的 0 不算數：等讀完、確定一張都沒有才發。讀不到就先不發，等它之後
      // 讀成功再試一次。
      try {
        await ref.read(practiceCollectionProvider.future);
      } catch (_) {
        if (mounted) _retryFirstDrawWhenCollectionLoads();
        return;
      }
      if (!mounted) return;
      // 下面數的是現在帳號的那一份。讀完的若是上一個帳號的（換了帳號、現在帳號的還沒讀到），
      // 現在帳號的那一份還不知道，不能當成 0：先不發，等它讀到再試一次（#186 第 7 件預審 P3-1）。
      final current = ref.read(practiceCurrentCollectionProvider);
      if (current.isLoading || current.hasError || !current.hasValue) {
        _retryFirstDrawWhenCollectionLoads();
        return;
      }
      final subscription = ref.read(subscriptionProvider);
      if (subscription.isLoading ||
          subscription.error != null ||
          !subscription.isFreeUser ||
          SupabaseService.currentUser?.id != accountId ||
          ref.read(unlockedPracticeGirlCountProvider) > 0) {
        return;
      }
      await ref.read(practiceChatApiServiceProvider).grantOnboardingDrawBonus();
      if (!mounted) return;
      if (!ref.read(practiceDataGateProvider).access.isReady) return;
      await ref
          .read(practiceChatControllerProvider.notifier)
          .refreshDrawQuotaStatus();
    } catch (_) {
      // fail-quiet：沒發成就維持現狀，額度列照舊、翻牌由 server 裁決。
    }
  }

  /// 等方案讀完（不在讀取中）再回答是不是確定的 Free：讀完有錯誤、不是 Free、
  /// 等超過 [kFirstDrawPlanWait]、或畫面已經拆掉都回 false。
  Future<bool> _confirmedFreeUser() async {
    bool confirmedFree(SubscriptionState s) => s.error == null && s.isFreeUser;
    final current = ref.read(subscriptionProvider);
    if (!current.isLoading) return confirmedFree(current);
    final loaded = Completer<SubscriptionState>();
    final subscription = ref.listenManual<SubscriptionState>(
      subscriptionProvider,
      (_, next) {
        if (!next.isLoading && !loaded.isCompleted) loaded.complete(next);
      },
    );
    try {
      final state = await loaded.future.timeout(kFirstDrawPlanWait);
      return mounted && confirmedFree(state);
    } on TimeoutException {
      return false;
    } finally {
      subscription.close();
    }
  }

  /// grid 版面常數：估算新卡捲動位置（[_estimatedCardOffset]）與 sliver 版面
  /// 共用單一真相，改版面不會讓捲動定位漂掉。
  static const int _gridCrossAxisCount = 2;
  static const double _gridSidePadding = 16;
  static const double _gridTopPadding = 16;
  static const double _gridBottomPadding = 32;
  static const double _gridSpacing = 12;
  static const double _gridAspectRatio = 0.62;

  /// 今日未翻的翻牌鈕脈動微光。repeat 鐵則：只在 !isRevealed && !reduceMotion
  /// 時跑；revealed／reduce-motion／dispose 一律 stop（不然 pumpAndSettle 會 hang）。
  late final AnimationController _drawPulse = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1400),
  );

  /// 剛抽到那一格的邊框發光：**單次** forward（[kCollectionHighlightGlow]）。
  ///
  /// 由儀式收卡的光球落位（[_onCeremonyArchived]）起跑——儀式停多久由使用者決定，
  /// 不能再固定等一段時間。捲動還沒到位時先記著，到位才亮，免得亮在畫面外。
  /// 走完即在 status listener 清掉 [_highlightProfileId]，絕不 repeat。
  late final AnimationController _highlight = AnimationController(
    vsync: this,
    duration: kCollectionHighlightGlow,
  )..addStatusListener((status) {
      if (status == AnimationStatus.completed && mounted) {
        setState(() => _highlightProfileId = null);
      }
    });

  final ScrollController _scrollController = ScrollController();

  /// 揭曉中的這張卡；掛 [GlobalKey] 供捲動定位與收卡光球找目標格。
  String? _highlightProfileId;
  final GlobalKey _highlightCardKey = GlobalKey();

  /// 捲到這張卡的兩段捲動還在跑。
  bool _scrollingToHighlight = false;

  /// 光球已落位但捲動還沒到位：到位後才亮。
  bool _glowPending = false;

  /// 這次抽牌開始時的已解鎖集合：揭曉時判斷新角色或重複角色（V3.1 規格 §5.14）。
  /// null＝沒有紀錄（抽牌中離開圖鑑又回來），儀式不掛 NEW 也不寫「已收藏」。
  Set<String>? _unlockedAtDrawStart;

  /// 儀式期間標題先顯示抽之前的數字（抽中後的 +1 會先在儀式底下到）；光球落位才換成
  /// 新數字並跳一下。null＝照實際數字顯示。
  int? _heldUnlockedCount;

  /// 這次抽到的新角色已經落位、但她的解鎖還沒到（存草稿比儀式慢）：解鎖到的那一刻才跳。
  /// 只等這一位；別的角色造成的數字變化只更新、不跳。
  String? _bumpOnUnlockProfileId;

  /// 「已收集」數字落位時跳一下：放大到 1.25 倍再回來、顏色閃一下那張卡的光色。單次
  /// forward，不 repeat；長度用 AppMotion 的慶祝檔。
  late final AnimationController _countBump = AnimationController(
    vsync: this,
    duration: AppMotion.celebrate,
  );
  Color _countBumpColor = AppColors.ctaStart;

  @override
  void dispose() {
    _collectionRecovery?.close();
    _drawPulse.dispose();
    _highlight.dispose();
    _countBump.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  /// 目前 filter 下 grid 實際顯示的清單（build 與捲動估算共用）。
  /// 已解鎖置頂、鎖卡沉底，兩組內都維持 catalog 原序。
  List<PracticeGirlProfile> _visibleProfiles() {
    final unlocked = {
      ...ref.read(practiceUnlockedProfileIdsProvider),
      // 揭曉中的這張卡已經抽中，但圖鑑的樂觀 +1 要等抽卡流程存完草稿才到，可能晚一兩幀。
      // 先把它排進已解鎖那一段，捲動估算與收卡光球的目標才不會指到它還沒解鎖時的位置。
      if (_highlightProfileId != null) _highlightProfileId!,
    };
    final filtered = _filter == null
        ? practiceGirlProfiles
        : practiceGirlProfiles.where((p) => p.rarity == _filter);
    return [
      ...filtered.where((p) => unlocked.contains(p.profileId)),
      ...filtered.where((p) => !unlocked.contains(p.profileId)),
    ];
  }

  /// 儀式揭曉開始（reduce-motion 為抽中當下）：收掉會濾掉這張卡的稀有度 filter、
  /// 標記並捲動到位。新卡與集滿後抽到的重複角色都走這裡；發光等光球落位。
  void _onRevealTarget(PracticeGirlProfile profile) {
    if (!mounted) return;
    _cardGuide.revealed(profile.profileId);
    _scheduleCardGuideCheck();
    setState(() {
      if (_filter != null && profile.rarity != _filter) {
        _filter = null; // filter 開著時這張卡可能不在 visible 清單：先收掉。
      }
      _highlightProfileId = profile.profileId;
    });
    _highlight
      ..stop()
      ..value = 0;
    _glowPending = false;
    _scrollingToHighlight = true;
    // 等 filter／highlight 的重建落地後才捲（這張卡要先進 visible 清單）。
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_scrollToHighlight(profile.profileId));
    });
  }

  /// 儀式揭曉時問：這位是不是這次才解鎖（抽牌前的紀錄裡沒有她）。
  bool? _isNewProfile(String profileId) {
    final before = _unlockedAtDrawStart;
    if (before == null) return null;
    return !before.contains(profileId);
  }

  /// 標題數字換回實際值。只有這次抽到的是新角色、而且她的解鎖已經到了才跳一下；解鎖晚到
  /// 就等到的那一刻再跳。重複角色、別的角色造成的數字變化只更新、不跳。
  void _releaseHeldCount(String profileId) {
    final isNew = _isNewProfile(profileId) ?? false;
    _unlockedAtDrawStart = null;
    if (_heldUnlockedCount == null) return;
    setState(() => _heldUnlockedCount = null);
    if (!isNew) return;
    if (ref.read(practiceUnlockedProfileIdsProvider).contains(profileId)) {
      _bumpCount(profileId);
    } else {
      _bumpOnUnlockProfileId = profileId;
    }
  }

  /// 「已收集」數字跳一下，顏色閃那張卡的光色（reduce-motion 不跳）。
  void _bumpCount(String profileId) {
    final reduceMotion =
        MediaQuery.maybeOf(context)?.disableAnimations ?? false;
    if (reduceMotion) return;
    setState(() {
      _countBumpColor =
          PracticeRevealTheme.of(practiceGirlRarityFor(profileId)).orb;
    });
    _countBump.forward(from: 0);
  }

  /// 收卡光球落位：標題數字 +1、點亮那一格。捲動還沒到位就先記著，到位再亮
  /// （reduce-motion 在抽中當下就會呼叫，這時捲動通常還在跑）。
  void _onCeremonyArchived(String profileId) {
    if (!mounted) return;
    // 14：光球到了只記下來；抽卡層這時還可能擋著觸控，等真的點得到才出現。
    _cardGuide.archived(profileId);
    _scheduleCardGuideCheck();
    _releaseHeldCount(profileId);
    if (_highlightProfileId != profileId) return;
    if (_scrollingToHighlight) {
      _glowPending = true;
      return;
    }
    _highlight.forward(from: 0);
  }

  /// 練習室資料換了一份（換帳號、登出、開始整理、重新放行）：上一份資料的翻牌暫存全部丟掉——抽之前的收藏、
  /// 儀式期間先顯示的數字、等著解鎖才跳的那一位、揭曉中的那張卡（#176 主審第 2 輪第 3 件）。關卡沒放行時
  /// 揭曉畫面已經收掉、等不到收卡，不丟的話，A 翻到卡還沒收就換成 B，B 的圖鑑標題會一直顯示 A 抽之前的
  /// 收藏數，A 抽到的那張卡也會排進 B 已收集的那一段。呼叫的地方會跟著重建畫面（它看著關卡的狀態）。
  void _forgetPreviousDataDraw() {
    _unlockedAtDrawStart = null;
    _heldUnlockedCount = null;
    _bumpOnUnlockProfileId = null;
    _highlightProfileId = null;
    // 14：上一份資料抽到的那張卡不能再指，也不留連點鎖。
    _cardGuide.dataChanged();
    _cardGuideOpeningId = null;
  }

  /// 收卡光球的目標格（global rect）：這張卡已建出來、而且中心在畫面內才回，
  /// 否則回 null，光球在原地收束（不飛到別張卡上誤導）。
  Rect? _archiveTargetRect(String profileId) {
    if (_highlightProfileId != profileId) return null;
    final card = _highlightCardKey.currentContext?.findRenderObject();
    final page = context.findRenderObject();
    if (card is! RenderBox || page is! RenderBox) return null;
    if (!card.attached || !card.hasSize || !page.hasSize) return null;
    final rect = card.localToGlobal(Offset.zero) & card.size;
    final pageRect = page.localToGlobal(Offset.zero) & page.size;
    return pageRect.contains(rect.center) ? rect : null;
  }

  /// 兩段捲動定位：builder 惰性 grid 裡遠處的卡尚未 build（拿不到 context），
  /// 先用版面常數估算 offset 捲近，讓卡片 build 出來後再 ensureVisible 精準對齊。
  /// 捲動在儀式背景下進行；光球落位時若捲動已到位就直接亮，否則到位後補亮。
  Future<void> _scrollToHighlight(String profileId) async {
    try {
      if (!mounted || _highlightProfileId != profileId) return;
      if (_highlightCardKey.currentContext == null &&
          _scrollController.hasClients) {
        final estimated = _estimatedCardOffset(profileId);
        if (estimated != null) {
          await _scrollController.animateTo(
            estimated.clamp(0.0, _scrollController.position.maxScrollExtent),
            duration: AppMotion.scroll,
            curve: AppMotion.easeOut,
          );
        }
      }
      if (!mounted || _highlightProfileId != profileId) return;
      final cardContext = _highlightCardKey.currentContext;
      if (cardContext != null && cardContext.mounted) {
        await Scrollable.ensureVisible(
          cardContext,
          alignment: 0.35,
          duration: AppMotion.scroll,
          curve: AppMotion.easeOut,
        );
      }
    } finally {
      if (mounted && _highlightProfileId == profileId) {
        _scrollingToHighlight = false;
        if (_glowPending) {
          _glowPending = false;
          _highlight.forward(from: 0);
        }
      }
      // 14：捲動到位了，再看一次卡片點不點得到。
      if (mounted) _scheduleCardGuideCheck();
    }
  }

  /// 由捲動 metrics 反推新卡所在 row 的 offset：
  /// 總內容高 = maxScrollExtent + viewport；grid 段高可由版面常數精算，
  /// 差值即 grid 之前（header＋filter chips）的高度。
  /// 注意：此推導假設 grid（含其 SliverPadding）是**最後一個 sliver**；
  /// 若之後在 grid 後面加 sliver，這裡要跟著扣掉其高度。
  double? _estimatedCardOffset(String profileId) {
    final visible = _visibleProfiles();
    final index = visible.indexWhere((p) => p.profileId == profileId);
    if (index < 0) return null;
    final position = _scrollController.position;
    final crossExtent =
        MediaQuery.of(context).size.width - _gridSidePadding * 2;
    if (crossExtent <= 0) return null;
    final tileWidth = (crossExtent - _gridSpacing * (_gridCrossAxisCount - 1)) /
        _gridCrossAxisCount;
    final rowExtent = tileWidth / _gridAspectRatio + _gridSpacing;
    final rows =
        (visible.length + _gridCrossAxisCount - 1) ~/ _gridCrossAxisCount;
    final gridExtent = rows * rowExtent - _gridSpacing;
    final total = position.maxScrollExtent + position.viewportDimension;
    final beforeGrid =
        total - gridExtent - _gridTopPadding - _gridBottomPadding;
    final row = index ~/ _gridCrossAxisCount;
    // 粗定位刻意比 ensureVisible 的 alignment 0.35 略高（視窗 1/4 處），讓卡片
    // 先 build 出來，fine-tune 只需再小捲一段。
    return beforeGrid +
        _gridTopPadding +
        row * rowExtent -
        position.viewportDimension * 0.25;
  }

  /// 額度列 v2（2026-08-09）：值來自進場唯讀 status 補水
  /// （[PracticeChatController.refreshDrawQuotaStatus]）與本 session draw
  /// 回應，何者較新用何者（epoch 防倒流）。仍只顯示已知真值：補水失敗／
  /// 過了 nextResetAt（窗已翻轉、數字失真）一律不顯示，寧缺勿誤。
  ({int remaining, int allowance, DateTime resetAt})? _currentFreeQuota(
    PracticeChatState state,
  ) {
    final allowance = state.drawFreeAllowance;
    final remaining = state.drawFreeRemaining;
    if (allowance == null || remaining == null || allowance <= 0) return null;
    // resetAt 缺失或 parse 失敗＝無法判斷窗是否翻轉 → fail-quiet 不顯示。
    final resetAt = DateTime.tryParse(state.drawNextResetAt ?? '');
    if (resetAt == null) return null;
    // 語意對齊 server：now >= nextResetAt 即失效（雙審 finding）。
    // 已知取捨：停留本頁跨過重置點時，要到下次 rebuild 才會消失——不掛
    // Timer（pending timer 會炸 widget 測試），重置點在台北中午、值極低。
    if (!DateTime.now().isBefore(resetAt)) return null;
    return (
      remaining: remaining.clamp(0, allowance),
      allowance: allowance,
      resetAt: resetAt,
    );
  }

  /// 翻牌鈕 gating（練習室舊 _requestNewPartner 的語義搬家，原件已刪，兩態分流）。
  /// 鐵律：本頁絕不 read-then-navigate autoDispose controller；build 有 watch
  /// 掛著 listener，這裡的 read 只是取當下值。
  ///
  /// [pressedOn]：這次翻牌按下去那一刻的練習資料（第一次按的時候記下來）。等首抽、等額度補水、等收藏、確認窗
  /// 回來，再走一次判斷時帶著它：資料關卡已經不是那一份（換了帳號、登出、重新整理過）就整個結束，不送、不跳提示，
  /// 也不拿新帳號的控制器接著翻（#176 主審第 2 輪第 2 件）。
  ///
  /// [skipQuotaRefreshWait]、[skipCollectionWait]：這次按的已經等過額度補水、等過收藏（每樣只等一次）。
  void _onDrawPressed({
    bool skipQuotaRefreshWait = false,
    bool skipCollectionWait = false,
    PracticeDataAccess? pressedOn,
  }) {
    final access = _currentDataAccess();
    if (pressedOn != null && access != pressedOn) return;
    final state = ref.read(practiceChatControllerProvider);
    if (state.isDrawing ||
        state.isPersistingTurn ||
        _waitingForFirstDrawGrant ||
        _waitingForAccount ||
        _waitingForDrawQuotaRefresh ||
        _waitingForCollection) {
      return;
    }
    // 首抽還在發：先等它回來再翻。搶在發放生效前送出，server 還沒有那一次首抽，會回
    // 402 把人鎖在付費頁（Codex 主審第 1 輪 P2）。
    final pendingGrant = _firstDrawGrant;
    if (pendingGrant != null) {
      unawaited(_drawAfterFirstDrawGrant(pendingGrant, pressedOn: access));
      return;
    }
    // 圖鑑讀不到、首抽的資格還沒確認：先不送（見 [_firstDrawBlockedByCollection]）。
    // 請他先讓圖鑑讀到：讀到之後會補發，再按就翻得到。狀態列上沒有「重試」可按（帶著上次
    // 的收藏重新讀取中）就不叫人按，只請他等一下。
    if (_firstDrawBlockedByCollection()) {
      _showDrawSnackBar(
        _CollectionLoadState.showsRetry(
          ref.read(practiceCurrentCollectionProvider),
        )
            ? kFirstDrawCollectionUnconfirmedMessage
            : kFirstDrawCollectionReloadingMessage,
      );
      return;
    }

    final notifier = ref.read(practiceChatControllerProvider.notifier);
    // 上一次翻牌沒拿到結果、還能用同一個 requestId 重送：直接重送，不做下面的付費前判斷、
    // 不帶同意。伺服器處理過就回放原本那筆（不再扣），沒處理過就照現在的規則裁決（要扣
    // 額度會回 409 先問）。
    if (notifier.hasResumableDrawRequest) {
      unawaited(_sendDraw());
      return;
    }
    // 額度補水還在路上（剛進頁，或剛買、升級、降級方案）、方案換了還沒確認、或手上的數字
    // 已經過了重置點（停在圖鑑跨過台北中午）：先補抓、等它回來再判斷。下面的判斷都看
    // 手上的「剩幾次、能不能加抽」：拿換方案前的數字，剛買 Essential 的人會被送回付費頁
    // （2026-10-30 dogfood），降級的人會跳過扣額度確認框（Codex 主審第 1 輪 P1）；拿舊窗
    // 的「剩 0 次」，Starter 會被送進付費頁（抽卡額度改版主審第 1 輪 P2）。
    if (!skipQuotaRefreshWait &&
        (notifier.drawQuotaRefreshInFlight != null ||
            notifier.drawQuotaUnconfirmed ||
            _drawQuotaSnapshotExpired(state))) {
      unawaited(_drawAfterQuotaRefresh(
        notifier,
        pressedOn: access,
        skipCollectionWait: skipCollectionWait,
      ));
      return;
    }
    if (notifier.drawQuotaUnconfirmed) {
      // 等過了還是沒確認（逾時、失敗）：不拿換方案前的數字翻，請他再按（再按會再補抓一次）。
      _showDrawSnackBar(kDrawQuotaUnconfirmedMessage);
      return;
    }
    // 現在帳號的收藏還不知道（第一次讀取中、換了帳號新帳號的還沒讀到、讀不到）：不判斷集滿、不開扣額度確認窗
    // （#186 第 7 件主審第 1 輪 P1、P2；冷啟動與換帳號同一個洞）。下面的判斷都看收了幾張：拿還沒讀到的 0 張，
    // 已集滿的人會跳過「角色已集滿」、直接用掉一次免費翻牌，扣額度確認窗也會寫錯這一次的機率、照樣收下同意。
    // 讀取中就轉圈等它讀到再判斷；讀不到、等太久就不送，請他重試或稍後再按。
    if (!_collectionKnown) {
      final collection = ref.read(practiceCurrentCollectionProvider);
      if (!skipCollectionWait && collection.isLoading) {
        unawaited(_continueAfterCollection(
          access,
          () => _onDrawPressed(
            skipQuotaRefreshWait: skipQuotaRefreshWait,
            skipCollectionWait: true,
            pressedOn: access,
          ),
        ));
        return;
      }
      _showDrawSnackBar(_collectionUnknownMessage(collection));
      return;
    }

    final unlockedCount = ref.read(unlockedPracticeGirlCountProvider);
    final collectionComplete = unlockedCount >= practiceGirlProfiles.length;

    if (!state.isRevealed) {
      // locked（今日首抽）：剩幾次不知道就不預判、直接翻，額度由 server 裁決
      // （Free 每日免費抽已於 2026-08-02 移除，只剩一次性首抽，進練習室就發，
      // 見 _maybeGrantFirstDraw；Free 無額度時 server 回 402 走 drawUpgradeRequired 分支；
      // 會扣額度的那一次 server 回 409，一樣跳扣額度確認窗）。
      if (state.drawUpgradeRequired) {
        context.push('/paywall', extra: PaywallEntry.practiceDraw);
        return;
      }
      if (state.drawQuotaExceeded) {
        _showDrawSnackBar(
          state.errorMessage ??
              practiceDrawUsedUpMessage(ref.read(subscriptionProvider).tier),
        );
        return;
      }
      // 這一翻已知會扣額度：跟換一位走同一套付費前判斷（扣額度確認窗、用完提示），不直接
      // 送出（抽卡額度改版 D13：以前這裡不看剩幾次就送，付費方案被伺服器直接扣額度，沒看
      // 到確認窗與機率）。不能加抽的（Free 的首抽可能還在發）照舊送出、由 server 裁決。
      if (_drawKnownToCostQuota(state)) {
        _drawWithPaidChecks(
          state,
          notifier,
          collectionComplete: collectionComplete,
          unlockedCount: unlockedCount,
          pressedOn: access,
        );
        return;
      }
      if (collectionComplete) {
        _confirmDraw(
          state,
          collectionComplete: true,
          unlockedCount: unlockedCount,
          pressedOn: access,
        );
        return;
      }
      unawaited(_sendDraw());
      return;
    }

    _drawWithPaidChecks(
      state,
      notifier,
      collectionComplete: collectionComplete,
      unlockedCount: unlockedCount,
      pressedOn: access,
    );
  }

  /// 真的翻牌鈕被按下（已經過原本的 enabled 判斷與觸覺）：09 還在就在同一下收起，接著照原樣翻牌一次。
  /// 不另建按鈕、不重播指標事件、不直接叫控制器：等首抽、等額度、確認窗、錯誤與付費頁都走 [_onDrawPressed]。
  void _onDrawButtonPressed() {
    if (_guideVisible) setState(() => _guideVisible = false);
    _onDrawPressed();
  }

  /// 09 只收起（點背景、對話框、讀屏關閉）。14 若在等 09 讓開，順便再看一次。
  void _dismissDrawGuide() {
    setState(() => _guideVisible = false);
    _scheduleCardGuideCheck();
  }

  /// 排一次 14 的檢查，在這一幀版面完成之後看。[requestFrame] 為 true 時畫面靜止也排一幀；
  /// false 只搭本來就會畫的下一幀（抽卡層的動畫幀），不持續要求重繪。
  void _scheduleCardGuideCheck({bool requestFrame = true}) {
    if (!_cardGuide.isPending) return;
    if (requestFrame) WidgetsBinding.instance.ensureVisualUpdate();
    if (_cardGuideCheckScheduled) return;
    _cardGuideCheckScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _cardGuideCheckScheduled = false;
      if (mounted) _checkCardGuide();
    });
  }

  /// 14 能不能出現（規格 v2.1 §5.2）：同一筆抽卡的成功、揭曉、收卡、解鎖都對上同一位，還是抽牌時
  /// 那一份資料；原本的抽卡層已經不攔、捲動到位，而且從那張卡中心打下去的 hit-test 真的落在它身上。
  /// 少一樣就等之後的畫面幀或狀態變化再看，不靠固定延遲。
  void _checkCardGuide() {
    if (!_cardGuide.isPending) return;
    // 上面疊了別的頁（已經離開這一頁）：不留到回來才出現。
    if (!(ModalRoute.of(context)?.isCurrent ?? true)) {
      setState(_cardGuide.finish);
      return;
    }
    final access = ref.read(practiceDataAccessProvider);
    final target = access.isReady
        ? _cardGuide.readyTarget(
            generation: access.generation,
            unlocked: ref.read(practiceUnlockedProfileIdsProvider),
          )
        : null;
    if (target != null &&
        !_scrollingToHighlight &&
        _cardGuideTargetTappable()) {
      setState(() {
        _cardGuide.show();
        // 等提示層自己量到卡片才算指著它（框、箭頭、讀屏範圍一起出現）。
        _cardGuideExposed = false;
        _guideVisible = false;
      });
      return;
    }
    _scheduleCardGuideCheck(requestFrame: false);
  }

  /// 14 那張卡現在點得到：整張在捲動區裡，而且從它中心打下去的 hit-test 路徑上有它（抽卡層還在
  /// 收卡、09 還蓋著都不算）。只量，不送模擬點擊。
  bool _cardGuideTargetTappable() {
    final card = _cardGuideAnchorKey.currentContext?.findRenderObject();
    final viewport = _scrollViewportKey.currentContext?.findRenderObject();
    if (card is! RenderBox || !card.attached || !card.hasSize) return false;
    if (viewport is! RenderBox || !viewport.attached || !viewport.hasSize) {
      return false;
    }
    final rect = card.localToGlobal(Offset.zero) & card.size;
    final visible =
        (viewport.localToGlobal(Offset.zero) & viewport.size).inflate(0.5);
    if (!visible.contains(rect.topLeft) ||
        !visible.contains(rect.bottomRight)) {
      return false;
    }
    final result = HitTestResult();
    WidgetsBinding.instance.hitTestInView(
      result,
      rect.center,
      View.of(context).viewId,
    );
    return result.path.any((entry) => entry.target == card);
  }

  /// 14 只收起（點背景、對話框、讀屏關閉）：不再出現。
  void _dismissCardGuide() {
    setState(() {
      _cardGuide.finish();
      _cardGuideExposed = false;
    });
  }

  /// 14 指著的卡（或還在等時就先被點的那張）要進練習了：點卡時再核對一次資料還在、這位真的已
  /// 解鎖，收起提示並記下正在開她。已經在開就不再推第二次（回 false）。
  bool _onGuidedCardOpen(String profileId) {
    if (_cardGuideOpeningId == profileId) return false;
    if (_cardGuide.targetId != profileId) return true;
    final valid = ref.read(practiceDataAccessProvider).isReady &&
        ref.read(practiceUnlockedProfileIdsProvider).contains(profileId);
    setState(() {
      _cardGuide.finish();
      _cardGuideExposed = false;
      if (valid) _cardGuideOpeningId = profileId;
    });
    return valid;
  }

  /// 從練習頁回來（或推頁失敗）：放開連點鎖，這張卡回到原本的操作，提示不重播。
  void _onGuidedCardSettled(String profileId) {
    if (!mounted || _cardGuideOpeningId != profileId) return;
    setState(() => _cardGuideOpeningId = null);
  }

  /// 現在這一份練習資料：資料關卡的狀態、世代與主人，三樣都一樣才是同一份（[PracticeDataAccess] 的相等）。
  /// 關卡每變一次（換帳號、登出、開始整理、重新放行）世代就加一，所以只要中間變過，就不會再相等。
  PracticeDataAccess _currentDataAccess() =>
      ref.read(practiceDataGateProvider).access;

  /// 手上的翻牌額度已經過了下一次重置點：數字是舊窗的。重置點不知道就不算過期。
  bool _drawQuotaSnapshotExpired(PracticeChatState state) {
    final resetAt = DateTime.tryParse(state.drawNextResetAt ?? '');
    return resetAt != null && !DateTime.now().isBefore(resetAt);
  }

  /// 這一窗已知還剩幾次免費翻牌；不知道、或數字已經過了重置點（補抓也沒回來）都回 null，
  /// 付費前判斷就不拿它擋人，交給伺服器裁決。
  int? _knownFreeRemaining(PracticeChatState state) =>
      _drawQuotaSnapshotExpired(state) ? null : state.drawFreeRemaining;

  /// 翻牌要先擋、等圖鑑讀到（#143 主審第 2 輪 P2）：圖鑑讀不到時裝上的監聽還在等
  /// （[_collectionRecovery]），送出去可能因為還沒有首抽被伺服器回 402、把人送進付費頁。
  /// 看的是按下去這一刻的方案，不是當初裝監聽時的 Free 判定（#143 主審第 3 輪 P2）：
  /// 現在確定是付費（例如從 SR 券的入口買完回來，或等圖鑑的時候升級）就不需要首抽，放行，
  /// 走原本的方案與額度判斷。方案讀的是現在登入的帳號；還在讀、讀到錯誤都不算確定，照樣
  /// 先擋。首抽領了還沒用的 Free 使用者也照樣先擋，圖鑑讀到就解除（#143 主審第 3 輪列的
  /// 可用性取捨）。
  bool _firstDrawBlockedByCollection() {
    if (_collectionRecovery == null) return false;
    final subscription = ref.read(subscriptionProvider);
    final confirmedPaid = !subscription.isLoading &&
        subscription.error == null &&
        !subscription.isFreeUser;
    return !confirmedPaid;
  }

  /// 現在帳號的收藏讀到了沒（#186 第 7 件主審第 1 輪）：手上有一份是這個帳號的才算（同一個帳號重新讀取中、讀不到
  /// 時留著的上一份也算，畫面上照樣顯示它）。第一次讀取中、換了帳號新帳號的還沒讀到、讀不到都不算：這時不知道收了
  /// 幾張，不能當成 0 張判斷集滿，也不能拿空的收藏算扣額度確認窗上的機率。
  bool get _collectionKnown =>
      ref.read(practiceCurrentCollectionProvider).hasValue;

  /// 現在帳號的收藏還不知道、這一次先不送的提示：狀態列上有「重試」就請他按（同 [_CollectionLoadState.showsRetry]），
  /// 還在讀就請他稍後再按。
  String _collectionUnknownMessage(AsyncValue<PracticeCollection> collection) =>
      _CollectionLoadState.showsRetry(collection)
          ? kFirstDrawCollectionUnconfirmedMessage
          : kDrawCollectionLoadingMessage;

  /// 等現在帳號的收藏讀到，最多 [kDrawCollectionWait]：讀到就回 true；讀不到（錯誤落定）、等太久都回 false。
  Future<bool> _waitForCurrentCollection() async {
    final settled = Completer<bool>();
    final subscription = ref.listenManual<AsyncValue<PracticeCollection>>(
      practiceCurrentCollectionProvider,
      (_, next) {
        if (settled.isCompleted) return;
        if (next.hasValue) {
          settled.complete(true);
        } else if (next.hasError && !next.isLoading) {
          settled.complete(false);
        }
      },
      fireImmediately: true,
    );
    try {
      return await settled.future
          .timeout(kDrawCollectionWait, onTimeout: () => false);
    } finally {
      subscription.close();
    }
  }

  /// 現在帳號的收藏還在讀：翻牌鈕轉圈等它（[_waitForCurrentCollection]），等完再接著做 [next]（那一步會再看一次
  /// 讀到了沒；還沒讀到就不送、跳提示，不再等）。等的時候資料關卡換了（換帳號、登出、重新整理過）就整個結束，不送、
  /// 不跳提示（#176 主審第 2 輪第 2 件）。
  Future<void> _continueAfterCollection(
    PracticeDataAccess pressedOn,
    VoidCallback next,
  ) async {
    setState(() => _waitingForCollection = true);
    await _waitForCurrentCollection();
    if (!mounted) return;
    setState(() => _waitingForCollection = false);
    if (_currentDataAccess() != pressedOn) return;
    next();
  }

  /// 這一翻已知會扣額度：伺服器說今天的免費翻牌剩 0 次、可以扣額度加抽，而且還沒過下一次
  /// 重置點（過了就是新的一窗，剩 0 是舊數字）。剩幾次不知道、重置點讀不懂、不能加抽，
  /// 都不算。
  bool _drawKnownToCostQuota(PracticeChatState state) {
    if (!_needsPaidDrawConfirmation(state)) return false;
    final resetAt = DateTime.tryParse(state.drawNextResetAt ?? '');
    return resetAt != null && DateTime.now().isBefore(resetAt);
  }

  /// 伺服器回 409：這一次會扣額度、要先同意。照伺服器這次的要求跳寫明扣額度的確認窗
  /// （價格照回應、附這一次的機率），確認才帶同意重送；訊息額度不夠付就上鎖提示。不走
  /// 付費前判斷、不看本機額度快照：手機時間比伺服器快時，回應的重置點會被當成已過期，
  /// 判斷會跳過確認直接再送，伺服器又回 409，一直重送（抽卡額度改版主審第 2 輪 P2）。
  ///
  /// 現在帳號的收藏還不知道時先不開確認窗（確認窗上的機率要照這個帳號收過的算；#186 第 7 件主審第 1 輪 P1）：
  /// 讀取中就轉圈等它讀到再開；讀不到、等太久就不開、不送，請他重試或稍後再按。[skipCollectionWait]：已經等過了。
  void _askForServerRequiredPaidDraw(
    PracticeChatState state, {
    bool skipCollectionWait = false,
  }) {
    final subscription = ref.read(subscriptionProvider);
    final cost = state.drawExtraCost ?? 0;
    if (cost > 0 &&
        (subscription.dailyRemaining < cost ||
            subscription.monthlyRemaining < cost)) {
      final drawUsedUp = practiceDrawUsedUpMessage(subscription.tier);
      _trackDrawQuotaBlock(QuotaBlockSource.precheck);
      ref
          .read(practiceChatControllerProvider.notifier)
          .lockDrawQuotaExceeded(message: drawUsedUp);
      _showDrawSnackBar(
        ref.read(practiceChatControllerProvider).errorMessage ?? drawUsedUp,
      );
      return;
    }
    // 伺服器回 409 的這一刻是哪一份資料：確認窗回來（或等完收藏）時對一次（#176 主審第 2 輪第 2 件）。
    final pressedOn = _currentDataAccess();
    if (!_collectionKnown) {
      final collection = ref.read(practiceCurrentCollectionProvider);
      if (!skipCollectionWait && collection.isLoading) {
        unawaited(_continueAfterCollection(
          pressedOn,
          () => _askForServerRequiredPaidDraw(state, skipCollectionWait: true),
        ));
        return;
      }
      _showDrawSnackBar(_collectionUnknownMessage(collection));
      return;
    }
    final unlocked = ref.read(unlockedPracticeGirlCountProvider);
    _confirmDraw(
      state,
      collectionComplete: unlocked >= practiceGirlProfiles.length,
      unlockedCount: unlocked,
      serverRequiresPaid: true,
      pressedOn: pressedOn,
    );
  }

  /// 付費前判斷（換一位，以及已知會扣額度的首抽共用）：Free 或已標升級 → 付費頁；免費
  /// 用完又不能加抽 → 還能升級的進付費頁、Essential 只提示；加抽額度不夠 → 用完提示；
  /// 要扣額度或集滿 → 確認窗；其他照常翻。
  void _drawWithPaidChecks(
    PracticeChatState state,
    PracticeChatController notifier, {
    required bool collectionComplete,
    required int unlockedCount,
    required PracticeDataAccess pressedOn,
  }) {
    // Free／已標升級 → 付費牆。
    final subscription = ref.read(subscriptionProvider);
    if (subscription.isFreeUser || state.drawUpgradeRequired) {
      _trackDrawQuotaBlock(QuotaBlockSource.precheck);
      context.push('/paywall', extra: PaywallEntry.practiceDraw);
      return;
    }

    // 伺服器剛說今天的翻牌用完了、或訊息額度不夠（429）：照它那句提示，不開付費頁。
    // 先看這個：加抽價不知道時（從進行中的練習還原、補水失敗），下面那支分不出
    // Essential，會誤開付費頁（第二刀預審 P2-1）。翻牌窗是台北中午 12 點換（不是
    // 「明天」）；Essential 不叫他升級。
    final drawUsedUp = practiceDrawUsedUpMessage(subscription.tier);
    if (state.drawQuotaExceeded) {
      notifier.lockDrawQuotaExceeded(message: drawUsedUp);
      _showDrawSnackBar(
        ref.read(practiceChatControllerProvider).errorMessage ?? drawUsedUp,
      );
      return;
    }

    // 今天的免費翻牌已知用完、加抽價也已知、現在不能加抽（Starter 沒有加抽；Essential
    // 今天的加抽用完或圖鑑集滿）：Essential 只提示每天中午 12 點恢復、不開付費頁（抽卡
    // 額度改版 D10），其他進付費頁。Essential 的加抽價是 0、圖鑑又沒集滿，代表伺服器那邊
    // 其實不是 Essential（訂閱快照過期、付費過期降 free 未同步）：payload 是 server 真實
    // tier 的鏡子，照舊進付費頁，絕不彈扣額度確認窗。加抽價不知道就不在本機擋，交給
    // 伺服器裁決（不同意就不扣，要扣會回 409 先問、用完會回 used_up）。
    if (_freeUsedUpWithoutExtra(state,
        collectionComplete: collectionComplete)) {
      _trackDrawQuotaBlock(QuotaBlockSource.precheck);
      final essentialOutOfDraws = subscription.isEssential &&
          ((state.drawExtraCost ?? 0) > 0 || collectionComplete);
      if (!essentialOutOfDraws) {
        context.push('/paywall', extra: PaywallEntry.practiceDraw);
        return;
      }
      notifier.lockDrawQuotaExceeded(message: drawUsedUp);
      _showDrawSnackBar(
        ref.read(practiceChatControllerProvider).errorMessage ?? drawUsedUp,
      );
      return;
    }

    if (_hasInsufficientPaidDrawQuota(subscription, state)) {
      _trackDrawQuotaBlock(QuotaBlockSource.precheck);
      notifier.lockDrawQuotaExceeded(message: drawUsedUp);
      _showDrawSnackBar(
        ref.read(practiceChatControllerProvider).errorMessage ?? drawUsedUp,
      );
      return;
    }

    if (_needsPaidDrawConfirmation(state) || collectionComplete) {
      _confirmDraw(
        state,
        collectionComplete: collectionComplete,
        unlockedCount: unlockedCount,
        pressedOn: pressedOn,
      );
      return;
    }

    unawaited(_sendDraw());
  }

  /// 額度不足事件（onboarding 轉換第 6 步）：翻牌被額度擋下、告訴使用者的那一刻。
  /// 只記錄，不影響額度判斷與付費頁；翻牌這邊分不出每日或每月，scope 一律 unknown。
  void _trackDrawQuotaBlock(QuotaBlockSource source) => unawaited(
        ref.read(funnelTrackerProvider).trackQuotaBlockShown(
              feature: QuotaBlockFeature.practice,
              scope: QuotaBlockScope.unknown,
              source: source,
            ),
      );

  /// 首抽還在發的時候按了翻牌：翻牌鈕轉圈等它回來（最多 [kFirstDrawGrantWait]），
  /// 再照常走一次翻牌判斷。發放失敗或逾時也照常送出、由 server 裁決，402 → 付費頁的
  /// 後備路徑不變；逾時之後首抽才到，補水會解除 402 的鎖。等的時候圖鑑讀不到（那一次
  /// 因此結束），再走一次判斷時會停在「先讓圖鑑讀到」（[_firstDrawBlockedByCollection]），
  /// 不送出。
  Future<void> _drawAfterFirstDrawGrant(
    Future<void> grant, {
    required PracticeDataAccess pressedOn,
  }) async {
    setState(() => _waitingForFirstDrawGrant = true);
    await grant.timeout(kFirstDrawGrantWait, onTimeout: () {});
    if (!mounted) return;
    setState(() => _waitingForFirstDrawGrant = false);
    // 逾時也只等這一次；只清自己等的那一次（同 [_startFirstDrawGrant]），圖鑑恢復後
    // 重新開始的那一次要留著讓翻牌等。
    if (identical(_firstDrawGrant, grant)) _firstDrawGrant = null;
    _onDrawPressed(pressedOn: pressedOn);
  }

  /// 額度補水還在路上、或方案換了還沒確認時按了翻牌：翻牌鈕轉圈等補水回來（最多
  /// [kDrawQuotaRefreshWait]），再用新的數字照常走一次翻牌判斷（這次按的只等這一次）。
  /// 方案換了卻沒有補水在路上（先前那發失敗或被翻牌作廢）就先補抓一次。逾時之後方案
  /// 還沒確認就不翻、請他再按；沒換方案的就用手上的數字照舊判斷。補水只更新數字、
  /// 解除過期的鎖，翻不翻得到照樣由 server 裁決。
  Future<void> _drawAfterQuotaRefresh(
    PracticeChatController notifier, {
    required PracticeDataAccess pressedOn,
    required bool skipCollectionWait,
  }) async {
    setState(() => _waitingForDrawQuotaRefresh = true);
    if (notifier.drawQuotaRefreshInFlight == null) {
      unawaited(notifier.refreshDrawQuotaStatus());
    }
    await _waitForDrawQuotaRefresh(notifier)
        .timeout(kDrawQuotaRefreshWait, onTimeout: () {});
    if (!mounted) return;
    setState(() => _waitingForDrawQuotaRefresh = false);
    _onDrawPressed(
      skipQuotaRefreshWait: true,
      skipCollectionWait: skipCollectionWait,
      pressedOn: pressedOn,
    );
  }

  /// 真的送出翻牌，回有沒有送。翻牌會花掉一次機會，翻到的新角色是不是第一局（固定一般難度、新手模式）又要看這個帳號
  /// 聊成功過沒有：手上沒有帳號進度就先轉圈等它，讀不到就不送、請他再試。等的時候換了帳號、登出或重新整理過，或已經
  /// 點開別的頁（例如一位已收藏的她）就整個結束，不送也不跳提示。通常手上就有，同一下就送。
  Future<bool> _sendDraw({
    bool srTicket = false,
    bool confirmPaidExtra = false,
    int? confirmPaidExtraCost,
  }) async {
    final guide = ref.read(practiceGuideProvider.notifier);
    if (guide.accountIfFresh == null) {
      final pressedOn = _currentDataAccess();
      setState(() => _waitingForAccount = true);
      final account = await guide.prepareNewConversation();
      if (!mounted) return false;
      setState(() => _waitingForAccount = false);
      if (_currentDataAccess() != pressedOn) return false;
      if (ModalRoute.of(context)?.isCurrent == false) return false;
      if (account is PracticeGuideAccountUnknown) {
        _showDrawSnackBar(kDrawAccountUnknownMessage);
        return false;
      }
    }
    await ref.read(practiceChatControllerProvider.notifier).drawNewPracticeGirl(
          srTicket: srTicket,
          confirmPaidExtra: confirmPaidExtra,
          confirmPaidExtraCost: confirmPaidExtraCost,
        );
    return true;
  }

  /// 等到沒有補水在路上為止：等的那發被新的一發作廢（例如等的時候方案又換了），就接著
  /// 等新的那發，不拿作廢那發之前的數字判斷（Codex 主審第 1 輪 P1）。
  Future<void> _waitForDrawQuotaRefresh(PracticeChatController notifier) async {
    for (var pending = notifier.drawQuotaRefreshInFlight;
        pending != null && mounted;
        pending = notifier.drawQuotaRefreshInFlight) {
      await pending;
    }
  }

  /// SR 限定翻牌券抽：券固定 SR、不扣額度，沒有「值不值」的猶豫 → 不彈確認框，
  /// 儀式本身就是慶祝。完成後刷新券狀態（成功→金券收起；已用 409→同樣收起）。
  Future<void> _onSrTicketPressed() async {
    final state = ref.read(practiceChatControllerProvider);
    if (state.isDrawing || state.isPersistingTurn || _waitingForAccount) return;
    final sent = await _sendDraw(srTicket: true);
    if (!sent || !mounted) return;
    ref.invalidate(srTicketStatusProvider);
  }

  /// 滿池後再抽可能重複、免費次數用完則會扣額度；兩者同時發生時合併成同一個
  /// AlertDialog，避免使用者連續確認兩次。
  /// [serverRequiresPaid]：伺服器剛回 409 要求先同意，不管本機數字怎麼說都寫明扣額度。
  /// [pressedOn]：見 [_onDrawPressed]；確認窗回來先對這個。
  Future<void> _confirmDraw(
    PracticeChatState state, {
    required bool collectionComplete,
    required int unlockedCount,
    required PracticeDataAccess pressedOn,
    bool serverRequiresPaid = false,
  }) async {
    final paidConfirmation =
        serverRequiresPaid || _needsPaidDrawConfirmation(state);
    // 確認窗上寫的價格：同一個數字寫在標題、內文，按確認時也帶給伺服器（同意綁價格）。
    final shownCost =
        state.drawExtraCost ?? AppConstants.essentialExtraDrawCost;
    // 確認窗上寫的機率（只有扣額度的確認窗寫）：按了確認先跟那時候的比一次（#186 第 7 件主審第 1 輪 P1）。
    final shownOddsLine = paidConfirmation ? _currentDrawOddsLine(state) : null;
    final messageParts = <String>[
      if (collectionComplete)
        '已收藏 $unlockedCount/${practiceGirlProfiles.length}，接下來可能抽到重複角色。',
      if (paidConfirmation) _paidDrawSpendMessage(state, cost: shownCost),
      // 扣額度翻牌＝付費取得隨機角色：確認前講這一次實際的機率（Apple 審核準則 3.1.1）。
      if (shownOddsLine != null)
        _drawOddsSentence(shownOddsLine,
            collectionComplete: collectionComplete),
    ];
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.brandSurface,
        title: Text(
          collectionComplete ? '角色已集滿' : '要用 $shownCost 則多翻一位嗎？',
          style: AppTypography.titleMedium.copyWith(
            color: AppColors.onBackgroundPrimary,
            fontWeight: FontWeight.w800,
          ),
        ),
        content: Text(
          messageParts.join('\n\n'),
          style: AppTypography.bodyMedium.copyWith(
            color: AppColors.onBackgroundSecondary,
            height: 1.5,
          ),
        ),
        actions: [
          TextButton(
            key: const ValueKey('collection-draw-cancel'),
            onPressed: () => Navigator.of(dialogContext).pop(false),
            style: TextButton.styleFrom(
              foregroundColor: AppColors.onBackgroundSecondary,
            ),
            child: const Text('取消'),
          ),
          FilledButton(
            key: const ValueKey('collection-draw-confirm'),
            onPressed:
                AppHaptics.onPress(() => Navigator.of(dialogContext).pop(true)),
            style: FilledButton.styleFrom(
              backgroundColor: AppColors.ctaStart,
              foregroundColor: AppColors.onCta,
            ),
            child: Text(collectionComplete ? '仍要翻牌' : '確認翻牌'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    // 確認窗開著的時候換了帳號、登出或重新整理過：這個確認是上一份資料的人按的，不送，也不拿新帳號的控制器
    // 重走判斷（#176 主審第 2 輪第 2 件）。
    if (_currentDataAccess() != pressedOn) return;
    final latest = ref.read(practiceChatControllerProvider);
    if (latest.isDrawing || latest.isPersistingTurn) return;
    final notifier = ref.read(practiceChatControllerProvider.notifier);
    // 確認窗開著的時候方案可能換了：按下去之後用最新的數字再判斷一次。額度還沒確認、
    // 或現在其實會扣額度而剛才的確認窗沒提，就不送出，重走一次翻牌判斷（等補水、跳出
    // 寫明扣額度的確認窗；Codex 主審第 2 輪 P1：集滿只問了「可能重複」，開著時降級，
    // 按「仍要翻牌」就被扣 5 則）。
    if (notifier.drawQuotaUnconfirmed ||
        notifier.drawQuotaRefreshInFlight != null ||
        (_needsPaidDrawConfirmation(latest) && !paidConfirmation)) {
      _onDrawPressed(pressedOn: pressedOn);
      return;
    }
    // 確認窗開著時，這一窗的免費翻牌已知用完、又已知不能加抽（例如方案換了）：不送注定
    // 被擋的請求，改走付費前判斷（Essential 只提示、其他付費頁；第二刀預審 P3-7）。
    // 那支判斷在這種狀態下只會上鎖或開付費頁，不會再開確認窗，不會繞圈。
    if (!paidConfirmation &&
        _freeUsedUpWithoutExtra(latest,
            collectionComplete: _collectionCompleteNow)) {
      _drawWithPaidChecks(
        latest,
        notifier,
        collectionComplete: _collectionCompleteNow,
        unlockedCount: ref.read(unlockedPracticeGirlCountProvider),
        pressedOn: pressedOn,
      );
      return;
    }
    // 確認窗開著的時候現在帳號的收藏變了（讀到更新的一份、翻到別的角色），或變成還不知道：確認窗上寫的「已集滿」、
    // 扣額度的機率可能已經不是這一次的。不拿這個確認送出，照現在的收藏重新判斷、重新跳確認窗（還不知道就先等它讀到；
    // #186 第 7 件主審第 1 輪 P1）。伺服器回 409 跳的窗照 409 的路重問，不走付費前判斷（手機時間快時那支會跳過確認）。
    if (!_collectionKnown ||
        _collectionCompleteNow != collectionComplete ||
        (shownOddsLine != null &&
            _currentDrawOddsLine(latest) != shownOddsLine)) {
      if (serverRequiresPaid) {
        _askForServerRequiredPaidDraw(latest);
      } else {
        _onDrawPressed(pressedOn: pressedOn);
      }
      return;
    }
    // 只有寫明扣額度的確認窗按了確認，才帶使用者同意（抽卡額度改版 D12）：伺服器只在
    // 看到同意、而且確認窗上的價格等於現價時扣額度。只問「可能重複」的確認不帶，萬一
    // 其實會扣，伺服器回 409 再問。
    unawaited(_sendDraw(
      confirmPaidExtra: paidConfirmation,
      confirmPaidExtraCost: paidConfirmation ? shownCost : null,
    ));
  }

  // ── 以下三個 helper 語義照抄 practice_chat_screen（Task 7 才收殺原件）──

  /// 這一次翻牌實際的機率：server 排除收藏過的與目前這位，擲中的稀有度沒有新角色
  /// 就依 SR→R→N 補位（practice_draw_odds.dart）。
  Map<PracticeGirlRarity, int> _currentDrawOdds(
    PracticeChatState state,
    Set<String> unlocked,
  ) =>
      practiceDrawEffectiveOdds(
        catalog: practiceGirlProfiles,
        excludedProfileIds: unlocked,
        currentProfileId: state.girl?.profileId,
      );

  /// 這一次實際的機率那一行（「翻牌機率：SR 10%・R 30%・N 60%」），照現在帳號的收藏算。只在收藏讀到之後用
  /// （扣額度確認窗不在還不知道時開；#186 第 7 件主審第 1 輪 P1）。
  String _currentDrawOddsLine(PracticeChatState state) => practiceDrawOddsLine(
        _currentDrawOdds(state, ref.read(practiceUnlockedProfileIdsProvider)),
      );

  /// 扣額度確認窗那一句：這一次實際的機率（[line]）；還沒集滿就附上機率怎麼隨收藏改變（集滿
  /// 後改成可能重複、回到基本機率，上面已經另外講）。
  String _drawOddsSentence(
    String line, {
    required bool collectionComplete,
  }) =>
      collectionComplete ? '$line。' : '$line（$kPracticeDrawOddsFallbackNote）。';

  /// 現在能扣額度加抽的話，加抽價與今天還能加抽幾次；不能就是 null。要同時成立：伺服器
  /// 說有加抽價、今天的加抽還有（舊伺服器沒帶剩幾次就當有，抽卡額度改版第二刀）、圖鑑
  /// 還沒集滿（集滿不開放付費加抽，D5）。
  ({int cost, int remaining})? _extraDrawOffer(
    PracticeChatState state, {
    required bool collectionComplete,
  }) {
    final cost = state.drawExtraCost ?? 0;
    final remaining =
        state.drawExtraRemaining ?? AppConstants.essentialDailyExtraDrawLimit;
    if (cost <= 0 || remaining <= 0 || collectionComplete) return null;
    return (cost: cost, remaining: remaining);
  }

  /// 今天的免費翻牌已知用完、加抽價也已知，而且現在不能加抽。加抽價不知道（null）不算。
  bool _freeUsedUpWithoutExtra(
    PracticeChatState state, {
    required bool collectionComplete,
  }) {
    final free = _knownFreeRemaining(state);
    return free != null &&
        free <= 0 &&
        state.drawExtraCost != null &&
        _extraDrawOffer(state, collectionComplete: collectionComplete) == null;
  }

  bool get _collectionCompleteNow =>
      ref.read(unlockedPracticeGirlCountProvider) >=
      practiceGirlProfiles.length;

  bool _needsPaidDrawConfirmation(PracticeChatState state) {
    final remaining = _knownFreeRemaining(state);
    return remaining != null &&
        remaining <= 0 &&
        _extraDrawOffer(state, collectionComplete: _collectionCompleteNow) !=
            null;
  }

  bool _hasInsufficientPaidDrawQuota(
    SubscriptionState subscription,
    PracticeChatState state,
  ) {
    final cost = state.drawExtraCost ?? 0;
    if (cost <= 0 || !_needsPaidDrawConfirmation(state)) return false;
    return subscription.dailyRemaining < cost ||
        subscription.monthlyRemaining < cost;
  }

  /// 加抽確認窗那一句（抽卡額度改版 §5.4）：價格是確認窗上寫的那個（照伺服器回的），
  /// 每天幾次照 [AppConstants.essentialDailyExtraDrawLimit]。
  String _paidDrawSpendMessage(PracticeChatState state, {required int cost}) {
    final allowance = state.drawFreeAllowance;
    const perDay = AppConstants.essentialDailyExtraDrawLimit;
    final spend = '多翻這一位會扣 $cost 則額度，每天限 $perDay 次。';
    if (allowance != null && allowance > 0) {
      return '今天 $allowance 次免費翻牌用完了，$spend';
    }
    return spend;
  }

  void _showDrawSnackBar(String message, {SnackBarAction? action}) {
    if (!mounted) return;
    // clearSnackBars 而非 hideCurrentSnackBar：連點時後者只淡出當前那條，
    // 佇列會持續堆積並跨頁面輪播（root messenger 佇列不隨本頁 dispose）。
    ScaffoldMessenger.of(context)
      ..clearSnackBars()
      ..showSnackBar(SnackBar(content: Text(message), action: action));
  }

  /// repeat 嚴格 gate：build 期同步校正（watch 的 state 一變就會重進來）。
  void _syncDrawPulse({required bool shouldPulse}) {
    if (shouldPulse) {
      if (!_drawPulse.isAnimating) _drawPulse.repeat(reverse: true);
    } else if (_drawPulse.isAnimating || _drawPulse.value != 0) {
      _drawPulse.stop();
      _drawPulse.value = 0;
    }
  }

  @override
  Widget build(BuildContext context) {
    final access = ref.watch(practiceDataAccessProvider);
    ref.listen<PracticeDataAccess>(practiceDataAccessProvider, (prev, next) {
      if (prev?.generation == next.generation) return;
      _forgetPreviousDataDraw();
      // 練習室資料關卡重新放行（換帳號後整理好、按了再試一次）：聊天控制器是新的一個，額度列跟伺服器重抓一次
      // （#176 主審第 1 輪）。
      if (!next.isReady) return;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _refreshDrawQuotaIfDataReady();
      });
    });
    // 關卡沒放行（整理中、清不掉、沒有人登入）：不建聊天控制器、不讀手機上的翻牌草稿，也不讓人翻牌，只顯示
    // 整理中或［再試一次］（#176 主審第 1 輪 P1-1）。
    if (!access.isReady) {
      return PracticeDataGateView(title: '角色圖鑑', access: access);
    }
    final unlocked = ref.watch(practiceUnlockedProfileIdsProvider);
    final unlockedCount = ref.watch(unlockedPracticeGirlCountProvider);
    // 翻牌鈕兩態顯示必須 watch：同時讓 autoDispose controller 在本頁存活。
    final chatState = ref.watch(practiceChatControllerProvider);
    final isFreeUser =
        ref.watch(subscriptionProvider.select((s) => s.isFreeUser));
    // 額度列「還能用 N 則多翻 M 位」：看伺服器給的加抽價與剩幾次、圖鑑有沒有集滿。
    final extraDrawOffer = _extraDrawOffer(
      chatState,
      collectionComplete: unlockedCount >= practiceGirlProfiles.length,
    );
    final reduceMotion =
        MediaQuery.maybeOf(context)?.disableAnimations ?? false;
    _syncDrawPulse(
      shouldPulse:
          !chatState.isRevealed && !chatState.isPersistingTurn && !reduceMotion,
    );

    // 402/429 事後錯誤呈現：只攔「翻牌在途 → 收場」的轉場（同步 gating 的
    // snackbar 由 _onDrawPressed 自己出，不會雙發）。
    ref.listen(practiceChatControllerProvider, (prev, next) {
      // 抽牌開始：拍下抽之前的已解鎖集合與數字（一般抽、確認後抽、SR 券都走這裡）。
      // 解鎖的 +1 要等抽中後存完草稿才到，這一刻一定還是抽之前的樣子。圖鑑還沒載到
      // （網路慢、讀取失敗，或換了帳號、新帳號的還沒讀到）就不拍：空集合會讓每張卡都被
      // 當成新角色，寧可不掛 NEW。
      if (prev != null && !prev.isDrawing && next.isDrawing) {
        final loaded =
            ref.read(practiceCurrentCollectionProvider).valueOrNull?.profileIds;
        _unlockedAtDrawStart = loaded?.toSet();
        _heldUnlockedCount =
            loaded == null ? null : ref.read(unlockedPracticeGirlCountProvider);
        _bumpOnUnlockProfileId = null; // 上一抽還沒等到的跳動不留到這一抽
        // 14：真的開始新的一抽。另存抽之前的收藏（原欄位收卡時會清掉）；已經抽到過一次就不再指上一張。
        _cardGuide.drawStarted(
          generation: ref.read(practiceDataAccessProvider).generation,
          unlockedBefore: loaded?.toSet(),
        );
        return;
      }
      if (prev == null || !prev.isDrawing || next.isDrawing) return;
      // 抽牌沒成功（錯誤、402／409／429、換一位失敗）：儀式只淡出不收卡，數字直接放回。
      final drawSucceeded = next.isRevealed &&
          next.errorMessage == null &&
          next.girl != null &&
          !next.drawConfirmRequired;
      if (!drawSucceeded) {
        _unlockedAtDrawStart = null;
        _heldUnlockedCount = null;
      }
      // 14：只有成功揭曉的那一位才算；失敗（含 402、409 待確認、429）這一抽作廢，不出提示。
      _cardGuide.drawEnded(
        succeededProfileId: drawSucceeded ? next.girl!.profileId : null,
      );
      if (_cardGuide.isPending) {
        _cardGuideName = next.girl!.displayName;
        _scheduleCardGuideCheck();
      }
      if (next.drawUpgradeRequired) {
        // 402＝Free 額度用完（產品拍板：絕不宣傳加抽）→ 直接進付費牆。
        // 402 常代表訂閱快照 stale（付費過期降 free 未同步）→ 順帶重同步一次
        // （沿用 paywall/settings 的 refresh seam；paywall 本身 initState 也會
        // refresh，重複呼叫 idempotent）。
        if (!mounted) return;
        _trackDrawQuotaBlock(QuotaBlockSource.server);
        AppHaptics.failure();
        unawaited(ref.read(subscriptionScreenRefreshProvider)());
        context.push('/paywall', extra: PaywallEntry.practiceDraw);
      } else if (next.drawConfirmRequired) {
        // 409＝這一次會扣額度但沒帶同意（抽卡額度改版 D12），伺服器沒扣：照伺服器這次的
        // 要求問，不出錯誤提示，也絕不自動再送。
        if (!mounted) return;
        _askForServerRequiredPaidDraw(next);
      } else if (next.drawQuotaExceeded || next.errorMessage != null) {
        if (next.drawQuotaExceeded) {
          _trackDrawQuotaBlock(QuotaBlockSource.server);
        }
        AppHaptics.failure();
        _showDrawSnackBar(next.errorMessage ?? '翻牌失敗了，再試一次。');
      }
    });

    // 這次抽到的新角色落位時解鎖還沒到：解鎖到的那一刻才 +1 並跳（V3.1 規格 §5.14）。
    ref.listen(practiceUnlockedProfileIdsProvider, (prev, next) {
      // 14：解鎖晚到時，等的就是這一刻。
      _scheduleCardGuideCheck();
      final pending = _bumpOnUnlockProfileId;
      if (pending == null || !next.contains(pending)) return;
      _bumpOnUnlockProfileId = null;
      _bumpCount(pending);
    });

    // 剛抽到那張卡的捲動與發光改由翻牌儀式通知（onRevealTarget／onArchived），
    // 不再監聽集合變大：重新整理圖鑑不會亂捲亂亮，集滿後抽到重複角色也標得到。

    final total = practiceGirlProfiles.length;
    final visible = _visibleProfiles();

    // 翻牌揭曉儀式疊在整頁（含 AppBar）最上層：揭曉期間標題列與返回鍵都被蓋住，
    // idle 時透明＋IgnorePointer，不影響底下互動。全 app 唯一掛載點。
    return Stack(
      children: [
        _buildScaffold(
          chatState: chatState,
          unlocked: unlocked,
          unlockedCount: unlockedCount,
          total: total,
          visible: visible,
          isFreeUser: isFreeUser,
          extraDrawOffer: extraDrawOffer,
        ),
        Positioned.fill(
          child: PracticeDrawCeremony(
            onRevealTarget: _onRevealTarget,
            archiveTargetRect: _archiveTargetRect,
            onArchived: _onCeremonyArchived,
            isNewProfile: _isNewProfile,
          ),
        ),
      ],
    );
  }

  Widget _buildScaffold({
    required PracticeChatState chatState,
    required Set<String> unlocked,
    required int unlockedCount,
    required int total,
    required List<PracticeGirlProfile> visible,
    required bool isFreeUser,
    required ({int cost, int remaining})? extraDrawOffer,
  }) {
    // 引導蓋著時，讀屏只留引導與它指著的那顆鈕：底下的票券、動態、篩選與卡片先不給讀屏碰，
    // 不會繞過攔截區誤觸（規格 v2.1 §4.2）。
    final guideCoversPage = _guideVisible;
    // 14 指著卡片時，讀屏只留提示與那張卡（底下的翻牌鈕、票券、篩選與其他卡先不給碰）。
    final cardGuideTarget = _cardGuide.targetId;
    final cardGuideCoversPage = _cardGuide.isShowing && _cardGuideExposed;
    final coversPage = guideCoversPage || cardGuideCoversPage;
    return Scaffold(
      backgroundColor: Colors.transparent,
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        centerTitle: true,
        // debrief「去圖鑑換人」用 context.go 收斂 stack 進來時 canPop 為
        // false，預設 AppBar 不會生返回鍵；顯式補一顆，落回首頁而不是卡死。
        leading: IconButton(
          icon: const Icon(
            Icons.arrow_back,
            color: AppColors.onBackgroundPrimary,
          ),
          onPressed: () {
            if (context.canPop()) {
              context.pop();
            } else {
              context.go('/');
            }
          },
        ),
        title: Text(
          '角色圖鑑',
          style: AppTypography.titleLarge.copyWith(
            color: AppColors.onBackgroundPrimary,
            fontWeight: FontWeight.w800,
          ),
        ),
        iconTheme: const IconThemeData(color: AppColors.onBackgroundPrimary),
      ),
      body: Stack(
        children: [
          BrandPageBackground(
            child: SafeArea(
              child: CustomScrollView(
                key: _scrollViewportKey,
                controller: _scrollController,
                slivers: [
                  SliverToBoxAdapter(
                    child: ExcludeSemantics(
                      excluding: cardGuideCoversPage,
                      child: _CollectionHeader(
                        unlockedCount: _heldUnlockedCount ?? unlockedCount,
                        countBump: _countBump,
                        countBumpColor: _countBumpColor,
                        total: total,
                        drawPulse: _drawPulse,
                        // 等首抽發完、等帳號進度、等額度補水回來、等收藏讀到的那一下也轉圈、不能再按。
                        drawIsDrawing: chatState.isDrawing ||
                            _waitingForFirstDrawGrant ||
                            _waitingForAccount ||
                            _waitingForDrawQuotaRefresh ||
                            _waitingForCollection,
                        drawEnabled: !chatState.isDrawing &&
                            !chatState.isPersistingTurn &&
                            !_waitingForFirstDrawGrant &&
                            !_waitingForAccount &&
                            !_waitingForDrawQuotaRefresh &&
                            !_waitingForCollection,
                        onDrawPressed: _onDrawButtonPressed,
                        drawAnchorKey: _drawButtonAnchorKey,
                        freeQuota: _currentFreeQuota(chatState),
                        freeTrialLine: practiceFreeTrialLine(
                          ref
                              .watch(practiceFreeTrialStatusProvider)
                              .valueOrNull,
                        ),
                        isFreeUser: isFreeUser,
                        extraDrawOffer: extraDrawOffer,
                        drawOdds: _currentDrawOdds(chatState, unlocked),
                      ),
                    ),
                  ),
                  // 模擬社群動態入口（Threads 版面）：唯讀 feed，只顯示已抽到
                  // 角色的貼文。放在標頭下方＝「認識了誰」之後自然接「她們最近
                  // 在做什麼」。
                  SliverToBoxAdapter(
                    child: ExcludeSemantics(
                      excluding: coversPage,
                      child: const _MomentsEntry(),
                    ),
                  ),
                  // SR 限定翻牌券（訂閱一次性權益，2026-08-08 拍板）三態：
                  // premium＋未用＝金券（點了直接券抽，儀式即慶祝）；free＝鎖定
                  // 灰券導 paywall；已用/載入中/讀取失敗＝不顯示（fail-quiet）。
                  SliverToBoxAdapter(
                    child: ExcludeSemantics(
                      excluding: coversPage,
                      child: _SrTicketSection(
                        onDrawTicket: _onSrTicketPressed,
                      ),
                    ),
                  ),
                  SliverToBoxAdapter(
                    child: ExcludeSemantics(
                      excluding: coversPage,
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(16, 18, 16, 0),
                        // 夥伴稿：稀有度 filter 是一條連體 segmented bar。
                        child: Container(
                          padding: const EdgeInsets.all(3),
                          decoration: BoxDecoration(
                            color: AppColors.brandInk.withValues(alpha: 0.58),
                            borderRadius: BorderRadius.circular(18),
                            border: Border.all(
                              color: Colors.white.withValues(alpha: 0.10),
                            ),
                          ),
                          child: Row(
                            children: [
                              Expanded(
                                child: _RarityFilterChip(
                                  chipKey:
                                      const ValueKey('collection-filter-all'),
                                  label: '全部',
                                  selected: _filter == null,
                                  onTap: () {
                                    AppHaptics.tap();
                                    setState(() => _filter = null);
                                  },
                                ),
                              ),
                              for (final rarity in PracticeGirlRarity.values)
                                Expanded(
                                  child: _RarityFilterChip(
                                    chipKey: ValueKey(
                                        'collection-filter-${rarity.label.toLowerCase()}'),
                                    label: rarity.label,
                                    selected: _filter == rarity,
                                    onTap: () {
                                      AppHaptics.tap();
                                      setState(() => _filter = rarity);
                                    },
                                  ),
                                ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                  // 圖鑑清單來自 server：載入中／連不上時格子會全是鎖卡，
                  // 不說一聲就像收藏被清空了。這條狀態列負責講實話。
                  SliverToBoxAdapter(
                    child: ExcludeSemantics(
                      excluding: coversPage,
                      child: _CollectionLoadState(
                        collection:
                            ref.watch(practiceCurrentCollectionProvider),
                        onRetry: () => ref
                            .read(practiceCollectionProvider.notifier)
                            .refresh(),
                      ),
                    ),
                  ),
                  SliverPadding(
                    padding: const EdgeInsets.fromLTRB(
                      _gridSidePadding,
                      _gridTopPadding,
                      _gridSidePadding,
                      _gridBottomPadding,
                    ),
                    sliver: SliverGrid.builder(
                      gridDelegate:
                          const SliverGridDelegateWithFixedCrossAxisCount(
                        crossAxisCount: _gridCrossAxisCount,
                        crossAxisSpacing: _gridSpacing,
                        mainAxisSpacing: _gridSpacing,
                        childAspectRatio: _gridAspectRatio,
                      ),
                      itemCount: visible.length,
                      itemBuilder: (context, index) {
                        final profile = visible[index];
                        final profileId = profile.profileId;
                        final isGuideTarget = profileId == cardGuideTarget;
                        // 14 指著（或剛點開）的那張卡：進練習前先經過引導，連點只推一次。
                        final guarded =
                            isGuideTarget || profileId == _cardGuideOpeningId;
                        Widget item = _CollectionCard(
                          profile: profile,
                          unlocked: unlocked.contains(profileId),
                          showGuideArrow: isGuideTarget && cardGuideCoversPage,
                          onBeforeOpen: guarded
                              ? () => _onGuidedCardOpen(profileId)
                              : null,
                          onOpenSettled: guarded
                              ? () => _onGuidedCardSettled(profileId)
                              : null,
                        );
                        if (guarded) {
                          // 14 的獨立定位點：亮框（[_highlightCardKey]）跑完拿掉也量得到同一張卡。
                          // 點開之後到回來之前也留著，外層換了也是同一張卡（回來時照樣重查場次）。
                          item = KeyedSubtree(
                            key: _cardGuideAnchorKey,
                            child: item,
                          );
                        }
                        if (profileId == _highlightProfileId) {
                          // 新解鎖高亮：GlobalKey 供 ensureVisible、微光包框。
                          item = KeyedSubtree(
                            key: _highlightCardKey,
                            child: _UnlockHighlight(
                              profileId: profile.profileId,
                              glow: _highlight,
                              child: item,
                            ),
                          );
                        }
                        return ExcludeSemantics(
                          excluding: guideCoversPage ||
                              (cardGuideCoversPage && !isGuideTarget),
                          child: item,
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (_guideVisible)
            Positioned.fill(
              child: CollectionDrawGuideOverlay(
                key: const ValueKey('collection-onboarding-guide'),
                targetKey: _drawButtonAnchorKey,
                viewportKey: _scrollViewportKey,
                scrollController: _scrollController,
                onDismiss: _dismissDrawGuide,
              ),
            ),
          if (_cardGuide.isShowing)
            Positioned.fill(
              child: CollectionCardGuideOverlay(
                key: const ValueKey('collection-onboarding-card-guide'),
                displayName: _cardGuideName,
                targetKey: _cardGuideAnchorKey,
                viewportKey: _scrollViewportKey,
                scrollController: _scrollController,
                onDismiss: _dismissCardGuide,
                onTargetChanged: (exposed) {
                  if (mounted) setState(() => _cardGuideExposed = exposed);
                },
              ),
            ),
        ],
      ),
    );
  }
}

/// 揭曉後新卡的單次微光高亮：光球落進來那一刻邊框亮起→淡出，由單一 forward-only
/// controller 驅動（走完由 screen 清掉高亮 id，本 widget 隨之卸載，絕不常駐）。強度映射
/// 見 [collectionHighlightIntensityAt]；顏色和收卡光球同一色（稀有度主題的 orb）。
class _UnlockHighlight extends StatelessWidget {
  const _UnlockHighlight({
    required this.profileId,
    required this.glow,
    required this.child,
  });

  final String profileId;
  final Animation<double> glow;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: glow,
      builder: (context, inner) {
        final intensity = collectionHighlightIntensityAt(glow.value);
        final orb =
            PracticeRevealTheme.of(practiceGirlRarityFor(profileId)).orb;
        return Container(
          key: ValueKey('collection-highlight-$profileId'),
          foregroundDecoration: BoxDecoration(
            borderRadius: BorderRadius.circular(18),
            border: Border.all(
              width: 2,
              color: orb.withValues(alpha: 0.9 * intensity),
            ),
          ),
          decoration: intensity <= 0.001
              ? null
              : BoxDecoration(
                  borderRadius: BorderRadius.circular(18),
                  boxShadow: [
                    BoxShadow(
                      color: orb.withValues(alpha: 0.5 * intensity),
                      blurRadius: 20,
                      spreadRadius: 2,
                    ),
                  ],
                ),
          child: inner,
        );
      },
      child: child,
    );
  }
}

/// 頁首：eyebrow → 漸層大標＋右側翻牌鈕 → 圖鑑副標 → 完成度數字＋漸層進度條。
class _CollectionHeader extends StatelessWidget {
  const _CollectionHeader({
    required this.unlockedCount,
    required this.countBump,
    required this.countBumpColor,
    required this.total,
    required this.drawPulse,
    required this.drawIsDrawing,
    required this.drawEnabled,
    required this.onDrawPressed,
    required this.drawAnchorKey,
    required this.freeQuota,
    required this.freeTrialLine,
    required this.isFreeUser,
    required this.extraDrawOffer,
    required this.drawOdds,
  });

  final int unlockedCount;

  /// 收卡落位時「已收集」數字跳一下（0→1 單次）；顏色閃一下 [countBumpColor]。
  final Animation<double> countBump;
  final Color countBumpColor;
  final int total;
  final Animation<double> drawPulse;
  final bool drawIsDrawing;
  final bool drawEnabled;
  final VoidCallback onDrawPressed;

  /// 新手引導（09）量位置用的定位點，包在真翻牌鈕外面，不改按鈕本身。
  final GlobalKey drawAnchorKey;

  /// 本窗免費翻牌（remaining/allowance）與下一次恢復時間；null＝本 session 尚無可信
  /// 資料，不顯示。
  final ({int remaining, int allowance, DateTime resetAt})? freeQuota;

  /// Free 試玩還剩幾場；沒有在算場次時是 null，不顯示。
  final String? freeTrialLine;

  /// 免費帳號沒有每日免費翻牌，額度列裡只會是那一次首抽，字要跟著換。
  final bool isFreeUser;

  /// 現在能扣額度加抽的話，加抽價與今天還能加抽幾次；不能就是 null。
  final ({int cost, int remaining})? extraDrawOffer;

  /// 額度列那一句。免費帳號只有那一次首抽（Onboarding 第 1 步）：不寫「今日」（ADR
  /// #35 §5：免費版不寫每日）。付費方案今天的免費翻牌用完時（抽卡額度改版 §5.4）：
  /// 還能加抽就講用幾則多翻幾位；不能加抽就講下一位什麼時候來。字串在 build 時算、
  /// 不掛 Timer：停在頁面上跨過重置點，整列會在下次 rebuild 消失。
  String _freeQuotaLine(
    ({int remaining, int allowance, DateTime resetAt}) quota,
  ) {
    if (isFreeUser) return '免費首抽 剩 ${quota.remaining} 次';
    final counts = '今日免費翻牌 剩 ${quota.remaining} / ${quota.allowance}';
    if (quota.remaining > 0) return counts;
    final offer = extraDrawOffer;
    if (offer != null) {
      return '$counts・還能用 ${offer.cost} 則多翻 ${offer.remaining} 位';
    }
    final day = practiceDrawResetDayLabel(quota.resetAt, DateTime.now());
    return '今天的翻牌用完了・下一位$day中午 12:00';
  }

  /// 這一次翻牌實際的機率（照收藏與目前這位、server 的補位規則算）。
  final Map<PracticeGirlRarity, int> drawOdds;

  @override
  Widget build(BuildContext context) {
    final progress = total == 0 ? 0.0 : (unlockedCount / total).clamp(0.0, 1.0);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'VIBESYNC COLLECTION',
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary,
              fontWeight: FontWeight.w700,
              letterSpacing: 2,
            ),
          ),
          const SizedBox(height: 12),
          DecoratedBox(
            decoration: BoxDecoration(
              color: AppColors.brandSurface.withValues(alpha: 0.72),
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: Colors.white.withValues(alpha: 0.08)),
            ),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Row(
                          children: [
                            Text(
                              '已收集 ',
                              style: AppTypography.titleLarge.copyWith(
                                color: AppColors.onBackgroundPrimary,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            AnimatedBuilder(
                              animation: countBump,
                              builder: (context, child) {
                                final bump =
                                    math.sin(math.pi * countBump.value);
                                return Transform.scale(
                                  scale: 1 + 0.25 * bump,
                                  child: Text(
                                    '$unlockedCount',
                                    key: const ValueKey(
                                        'collection-completion-count'),
                                    style: AppTypography.titleLarge.copyWith(
                                      color: Color.lerp(
                                        AppColors.ctaStart,
                                        countBumpColor,
                                        bump,
                                      ),
                                      fontWeight: FontWeight.w800,
                                    ),
                                  ),
                                );
                              },
                            ),
                            Text(
                              ' / $total',
                              style: AppTypography.titleLarge.copyWith(
                                color: AppColors.onBackgroundSecondary,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 12),
                      KeyedSubtree(
                        key: drawAnchorKey,
                        child: _CollectionDrawButton(
                          pulse: drawPulse,
                          isDrawing: drawIsDrawing,
                          enabled: drawEnabled,
                          onPressed: onDrawPressed,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(
                    '收藏完成度',
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                  const SizedBox(height: 8),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(999),
                    child: Container(
                      height: 8,
                      color: Colors.white.withValues(alpha: 0.08),
                      alignment: Alignment.centerLeft,
                      child: FractionallySizedBox(
                        widthFactor: progress,
                        heightFactor: 1,
                        child: Container(
                          key: const ValueKey('collection-progress-fill'),
                          decoration: const BoxDecoration(
                            color: AppColors.ctaStart,
                          ),
                        ),
                      ),
                    ),
                  ),
                  if (freeQuota != null) ...[
                    const SizedBox(height: 8),
                    Row(
                      children: [
                        const Icon(
                          Icons.style_outlined,
                          size: 14,
                          color: AppColors.onBackgroundSecondary,
                        ),
                        const SizedBox(width: 6),
                        // 用完時的句子比較長：小螢幕、大字級要能換行，不能撐破。
                        Flexible(
                          child: Text(
                            _freeQuotaLine(freeQuota!),
                            key: const ValueKey('collection-free-quota-line'),
                            style: AppTypography.caption.copyWith(
                              color: AppColors.onBackgroundSecondary,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                  if (freeTrialLine != null) ...[
                    const SizedBox(height: 6),
                    Text(
                      freeTrialLine!,
                      key: const ValueKey('collection-free-trial-line'),
                      style: AppTypography.caption.copyWith(
                        color: AppColors.onBackgroundSecondary,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ],
                  // 翻牌是隨機抽：這一次實際的機率一直寫在翻牌鈕這一區，還沒集滿就
                  // 附上機率怎麼隨收藏改變（Apple 審核準則 3.1.1）。圖鑑還在載入時
                  // 收藏是空的、數字是基本機率，規則那句照樣看得到。
                  const SizedBox(height: 6),
                  Text(
                    practiceDrawOddsLine(drawOdds),
                    key: const ValueKey('collection-draw-odds-line'),
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                  if (unlockedCount < total)
                    Text(
                      kPracticeDrawOddsFallbackNote,
                      key: const ValueKey('collection-draw-odds-note'),
                      style: AppTypography.caption.copyWith(
                        color: AppColors.onBackgroundSecondary,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 標題右側的翻牌鈕：實色橘 CTA。今日未翻時仍可保留極淡 pulse，但不常駐彩色 glow。
/// [pulse]（repeat 呼吸）驅動 boxShadow alpha；revealed 時 pulse 停在 0＝定光。
class _CollectionDrawButton extends StatelessWidget {
  const _CollectionDrawButton({
    required this.pulse,
    required this.isDrawing,
    required this.enabled,
    required this.onPressed,
  });

  final Animation<double> pulse;
  final bool isDrawing;
  final bool enabled;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: pulse,
      builder: (context, child) {
        return GestureDetector(
          key: const ValueKey('collection-draw-button'),
          behavior: HitTestBehavior.opaque,
          // 翻牌是全 app 最有儀式感的按鈕：按下就給最重一級（dogfood 點名要重）。
          onTap: enabled
              ? () {
                  AppHaptics.medium();
                  onPressed();
                }
              : null,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 44),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              decoration: BoxDecoration(
                color: AppColors.ctaStart,
                borderRadius: BorderRadius.circular(18),
              ),
              child: child,
            ),
          ),
        );
      },
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (isDrawing)
            const SizedBox(
              height: 14,
              width: 14,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: AppColors.brandInk,
              ),
            )
          else
            const Icon(
              Icons.style_rounded,
              size: 16,
              color: AppColors.brandInk,
            ),
          const SizedBox(width: 6),
          Text(
            '翻牌',
            style: AppTypography.titleSmall.copyWith(
              color: AppColors.brandInk,
              fontWeight: FontWeight.w900,
            ),
          ),
          const SizedBox(width: 2),
          const Icon(
            Icons.chevron_right_rounded,
            size: 18,
            color: AppColors.brandInk,
          ),
        ],
      ),
    );
  }
}

class _RarityFilterChip extends StatelessWidget {
  const _RarityFilterChip({
    required this.chipKey,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final Key chipKey;
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return PressableScale(
      child: GestureDetector(
        key: chipKey,
        onTap: onTap,
        behavior: HitTestBehavior.opaque,
        child: AnimatedContainer(
          duration: AppMotion.enter,
          curve: AppMotion.easeOut,
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 9),
          decoration: BoxDecoration(
            color: selected
                ? AppColors.ctaStart.withValues(alpha: 0.14)
                : Colors.transparent,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(
              color: selected
                  ? AppColors.ctaStart.withValues(alpha: 0.45)
                  : Colors.transparent,
            ),
          ),
          child: Text(
            label,
            textAlign: TextAlign.center,
            style: AppTypography.caption.copyWith(
              color: selected
                  ? AppColors.brandFlame
                  : AppColors.onBackgroundSecondary,
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
      ),
    );
  }
}

class _CollectionCard extends ConsumerWidget {
  const _CollectionCard({
    required this.profile,
    required this.unlocked,
    this.showGuideArrow = false,
    this.onBeforeOpen,
    this.onOpenSettled,
  });

  final PracticeGirlProfile profile;
  final bool unlocked;

  /// 14 指著這張卡時，照片右下角的小箭頭（裝飾：點到等於點卡）。
  final bool showGuideArrow;

  /// 14 引導中的這張卡：進練習前先問一次（收起提示、連點不推第二次）；回 false 就不推。
  final bool Function()? onBeforeOpen;

  /// 從練習頁回來（或推頁失敗）時通知。
  final VoidCallback? onOpenSettled;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rarity = profile.rarity;
    // 批 3：free 每日免費抽已移除，「每日」字樣只對付費 tier 為真。
    final isPremium = ref.watch(subscriptionProvider).isPremium;

    final content = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: ClipRRect(
            borderRadius: BorderRadius.circular(18),
            child: Stack(
              fit: StackFit.expand,
              children: [
                _CollectionCardPhoto(profile: profile, locked: !unlocked),
                if (unlocked) ...[
                  Positioned(
                    top: 6,
                    left: 6,
                    child: PracticeRarityBadge(rarity: rarity),
                  ),
                  if (showGuideArrow)
                    Positioned(
                      right: 8,
                      bottom: 8,
                      child: CollectionCardGuideArrow(
                        key: ValueKey(
                          'collection-onboarding-target-${profile.profileId}',
                        ),
                      ),
                    ),
                ] else
                  // 夥伴稿：鎖卡是剪影＋圓形鎖頭，不再用問號。
                  Center(
                    child: Container(
                      key: ValueKey('collection-mystery-${profile.profileId}'),
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: Colors.white.withValues(alpha: 0.10),
                      ),
                      child: Icon(
                        Icons.lock_rounded,
                        size: 22,
                        color: Colors.white.withValues(alpha: 0.62),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 8),
        if (unlocked) ...[
          Text(
            profile.displayName,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppTypography.titleSmall.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            profile.professionLabel,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary,
            ),
          ),
          const SizedBox(height: 6),
          PracticeRarityStars(rarity: rarity),
        ] else
          SizedBox(
            width: double.infinity,
            child: Text(
              // 「每日」字樣只對付費 tier 為真（批 3）。
              isPremium ? '尚未解鎖 · 每日翻牌' : '尚未解鎖',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              textAlign: TextAlign.center,
              style: AppTypography.caption.copyWith(color: Colors.white54),
            ),
          ),
      ],
    );

    // 夥伴稿：卡片本身不帶稀有度彩邊，稀有度只由左上角 badge 與星等表示。
    final body = Container(
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(
        color: AppColors.brandSurface.withValues(alpha: 0.6),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
      ),
      child: content,
    );

    return GestureDetector(
      key: ValueKey('collection-card-${profile.profileId}'),
      behavior: HitTestBehavior.opaque,
      onTap: () {
        if (unlocked) {
          if (onBeforeOpen != null && !onBeforeOpen!()) return;
          final settled = onOpenSettled;
          // 已抽卡直進練習室：profileId 走路由 query、開局由對話頁自己發起
          // （controller 是 autoDispose，在這裡先 read+seed 會在導航間隙零
          // listener 被 dispose）。看大圖由對話頁 profile sheet 承擔。
          context
              .push('/practice-chat?profileId=${profile.profileId}')
              // 聊完回來場次可能少了一場，重新查。
              .then((_) {
            if (context.mounted) {
              ref.invalidate(practiceFreeTrialStatusProvider);
            }
          }).whenComplete(() => settled?.call());
          return;
        }
        ScaffoldMessenger.of(context)
          ..clearSnackBars()
          ..showSnackBar(SnackBar(
            content: Text(isPremium ? '每日翻牌有機會遇到她' : '翻牌有機會遇到她'),
          ));
      },
      child: body,
    );
  }
}

/// 收藏頁專用縮圖：大量同屏時必 cacheWidth 降採樣，不解全尺寸原圖。
/// 鎖卡要剪影、畫質用 low，故此頁自建輕量版（fallback 行為比照 PracticeGirlPhoto）。
class _CollectionCardPhoto extends StatelessWidget {
  const _CollectionCardPhoto({required this.profile, required this.locked});

  final PracticeGirlProfile profile;
  final bool locked;

  @override
  Widget build(BuildContext context) {
    Widget image = Image.asset(
      profile.photoAssetPath,
      fit: BoxFit.cover,
      alignment: Alignment.topCenter,
      filterQuality: FilterQuality.low,
      cacheWidth: 360,
      errorBuilder: (context, error, stack) => _fallback(),
    );
    if (!locked) return image;
    // 鎖卡：剪影矩陣壓到近全黑（保輪廓不露細節），overlay 只做勻化。
    image = ColorFiltered(
      colorFilter: const ColorFilter.matrix(_silhouetteMatrix),
      child: image,
    );
    return Stack(
      fit: StackFit.expand,
      children: [
        image,
        DecoratedBox(
          decoration:
              BoxDecoration(color: Colors.black.withValues(alpha: 0.25)),
        ),
      ],
    );
  }

  /// asset 載入失敗：profileId 決定的穩定底色＋首字母，永不 crash
  /// （比照 PracticeGirlPhoto 的 fallback 行為；鎖卡不顯示首字母）。
  Widget _fallback() {
    final hue = (profile.profileId.hashCode % 360).abs().toDouble();
    final bg = HSLColor.fromAHSL(1, hue, 0.42, 0.52).toColor();
    final initial = profile.displayName.isNotEmpty
        ? profile.displayName.substring(0, 1)
        : '?';
    return Container(
      alignment: Alignment.center,
      color: bg,
      child: Text(
        locked ? '?' : initial,
        style: AppTypography.bodyMedium.copyWith(
          color: Colors.white,
          fontWeight: FontWeight.w700,
          fontSize: 30,
        ),
      ),
    );
  }
}

/// SR 限定翻牌券卡（訂閱一次性權益）三態呈現；同一張卡的鎖定/可用兩個狀態，
/// 訂閱前後視覺連續（Free 的鎖定灰券就是升級鉤子）。已用/載入中/讀取失敗
/// 一律收起：券是 bonus 不是主流程，絕不因它擋圖鑑。
class _SrTicketSection extends ConsumerWidget {
  const _SrTicketSection({required this.onDrawTicket});

  final Future<void> Function() onDrawTicket;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isPremium =
        ref.watch(subscriptionProvider.select((s) => s.isPremium));
    if (!isPremium) {
      return _SrTicketCard(
        cardKey: const ValueKey('collection-sr-ticket-locked'),
        locked: true,
        onTap: () => context.push('/paywall', extra: PaywallEntry.practiceDraw),
      );
    }
    final status = ref.watch(srTicketStatusProvider);
    final available = status.maybeWhen(
      data: (s) => s.granted && !s.consumed,
      orElse: () => false,
    );
    if (!available) return const SizedBox.shrink();
    return _SrTicketCard(
      cardKey: const ValueKey('collection-sr-ticket'),
      locked: false,
      onTap: onDrawTicket,
    );
  }
}

class _SrTicketCard extends StatelessWidget {
  const _SrTicketCard({
    required this.cardKey,
    required this.locked,
    required this.onTap,
  });

  final Key cardKey;
  final bool locked;
  final void Function() onTap;

  static const _gold = AppColors.avatarHerEnd;

  @override
  Widget build(BuildContext context) {
    final accent = locked ? AppColors.onBackgroundSecondary : _gold;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
      child: GestureDetector(
        key: cardKey,
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          decoration: BoxDecoration(
            color: accent.withValues(alpha: locked ? 0.06 : 0.10),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: accent.withValues(alpha: 0.55)),
            boxShadow: locked
                ? const []
                : [
                    BoxShadow(
                      color: _gold.withValues(alpha: 0.18),
                      blurRadius: 14,
                    ),
                  ],
          ),
          child: Row(
            children: [
              Icon(
                locked ? Icons.lock_outline : Icons.auto_awesome,
                size: 20,
                color: accent,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'SR 限定翻牌 ×1',
                      style: AppTypography.labelMedium.copyWith(
                        color: locked
                            ? AppColors.onBackgroundPrimary
                                .withValues(alpha: 0.8)
                            : _gold,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      locked ? '訂閱就送，翻開必得 SR、直接解鎖 Game' : '保底 SR，翻開直接解鎖 Game',
                      style: AppTypography.caption.copyWith(
                        color: AppColors.onBackgroundSecondary,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  color: accent.withValues(alpha: locked ? 0.14 : 0.22),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  locked ? '訂閱解鎖' : '翻開',
                  style: AppTypography.caption.copyWith(
                    color: locked ? AppColors.onBackgroundPrimary : _gold,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 圖鑑載入狀態列。已有集合（含樂觀 +1 後的重抓）時完全不出現——只在
/// 「還沒拿到清單」時講話，避免把整片鎖卡誤讀成收藏被清空。換了帳號、新帳號的還沒讀到
/// 時，上一個帳號的那一份不算「已有集合」（[practiceCurrentCollectionProvider]，#186 第 7 件）。
class _CollectionLoadState extends StatelessWidget {
  const _CollectionLoadState({required this.collection, required this.onRetry});

  static const loadingKey = ValueKey('collection-load-state-loading');
  static const errorKey = ValueKey('collection-load-state-error');

  final AsyncValue<PracticeCollection> collection;
  final VoidCallback onRetry;

  /// 狀態列上有沒有「重試」可按：讀不到、而且不是帶著上次的收藏重新讀取中（那時整條
  /// 不畫）。[build] 照它畫按鈕，翻牌的提示也照它決定要不要叫人按重試，兩邊不會說不一樣
  /// （#143 主審第 3 輪 P3）。
  static bool showsRetry(AsyncValue<PracticeCollection> collection) =>
      collection.hasError && !(collection.hasValue && collection.isLoading);

  @override
  Widget build(BuildContext context) {
    final failed = collection.hasError;
    // 手上有上次讀到的收藏時，重新讀取中不打擾；但讀不到（錯誤已經落定）一定要講、給
    // 重試：重建逾時時錯誤裡還留著舊的一份，原本整條不畫，連重試鈕都沒有，圖鑑就停在
    // 舊的那一份（#143 主審 P2）。
    final stale = collection.hasValue;
    if (stale && !(failed && !collection.isLoading)) {
      return const SizedBox.shrink();
    }
    final message = !failed
        ? '正在讀取你的收藏…'
        : stale
            ? '連不上，圖鑑沒有更新，先顯示上次的收藏。'
            : '連不上，圖鑑先顯示不出來。';
    return Padding(
      key: failed ? errorKey : loadingKey,
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
      child: Row(
        children: [
          Expanded(
            child: Text(
              message,
              style: AppTypography.caption.copyWith(
                color: AppColors.onBackgroundSecondary,
              ),
            ),
          ),
          if (showsRetry(collection))
            TextButton(
              onPressed: onRetry,
              style: TextButton.styleFrom(
                foregroundColor: AppColors.ctaStart,
                padding: const EdgeInsets.symmetric(horizontal: 10),
                minimumSize: const Size(0, 32),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              child: const Text('重試'),
            ),
        ],
      ),
    );
  }
}

/// 動態 feed 入口。刻意是一條緊湊的列，不是又一張大卡——圖鑑本身已經很滿，
/// 入口只要看得到、按得到就夠。
class _MomentsEntry extends StatelessWidget {
  const _MomentsEntry();

  static const entryKey = ValueKey('collection-moments-entry');

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: PressableScale(
        child: GestureDetector(
          key: entryKey,
          behavior: HitTestBehavior.opaque,
          onTap: AppHaptics.onPress(() => context.push('/practice-moments')),
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: AppColors.brandSurface.withValues(alpha: 0.72),
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: Colors.white.withValues(alpha: 0.08)),
            ),
            child: Padding(
              // 右內距 18：品牌標記的墨跡貼齊自身邊框，不像 Icon 字面自帶留白，
              // 補回留白才能維持原本 chevron 的視覺右間距。
              padding: const EdgeInsets.fromLTRB(14, 12, 18, 12),
              child: Row(
                children: [
                  Icon(
                    Icons.forum_outlined,
                    size: 20,
                    color: AppColors.ctaStart.withValues(alpha: 0.9),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '她們的動態',
                          style: AppTypography.titleMedium.copyWith(
                            color: AppColors.onBackgroundPrimary,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '看看已經抽到的角色最近在做什麼',
                          style: AppTypography.caption.copyWith(
                            color: AppColors.onBackgroundSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                  // 標記墨跡左右都貼齊自身邊框，Expanded 會讓副標直接抵住它；
                  // 補一段與左側圖示同寬的間距，放大字級時才不會黏在一起。
                  const SizedBox(width: 12),
                  SvgPicture.asset(
                    'assets/images/vibesync_logo.svg',
                    width: 32,
                    height: 32,
                    colorFilter: const ColorFilter.mode(
                      AppColors.onBackgroundSecondary,
                      BlendMode.srcIn,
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
