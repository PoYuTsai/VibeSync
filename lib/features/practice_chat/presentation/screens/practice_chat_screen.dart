import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/ai_data_sharing_consent.dart';
import '../../../../shared/widgets/chat_bubble.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../../subscription/data/providers/subscription_providers.dart';
import '../../../subscription/presentation/paywall_entry.dart';
import '../../../subscription/presentation/quota_copy.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_guide_providers.dart';
import '../../data/services/practice_chat_api_service.dart'
    show
        PracticeFreeTrialStatus,
        PracticeTrialBlock,
        practiceFreeTrialTodayStale;
import '../../data/repositories/practice_game_intro_store.dart';
import '../../data/repositories/practice_session_repository.dart';
import '../../data/services/practice_data_gate.dart';
import '../../domain/entities/practice_acquaintance_origin.dart';
import '../../domain/entities/practice_chat_quote.dart';
import '../../domain/entities/practice_hint.dart';
import '../../domain/entities/practice_learning_mode.dart';
import '../../domain/entities/practice_message.dart';
import '../../domain/entities/practice_profile.dart';
import '../../domain/entities/practice_session.dart';
import '../../domain/practice_guide_policy.dart';
import '../widgets/practice_chat_quote_widgets.dart';
import '../widgets/practice_data_gate_view.dart';
import '../widgets/practice_debrief_card.dart';
import '../widgets/practice_game_coach_intro.dart';
import '../widgets/practice_game_intro_sheet.dart';
import '../widgets/practice_girl_photo.dart';
import '../widgets/practice_guide_overlay.dart';
import '../widgets/practice_profile_sheet.dart';
import '../widgets/practice_temperature_copy.dart';
import '../widgets/practice_temperature_style.dart';
import '../widgets/practice_trial_used_up_sheet.dart';
import '../widgets/practice_wait_progress.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';
import '../../../../shared/widgets/brand/brand_dialog.dart';
import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_icons.dart';

/// AI 實戰練習室主畫面：點入直接進聊天（不選目標）。
/// 使用者先發訊息，AI 扮演模擬對象回覆；最多 20 回合；
/// 結束練習產一張教練拆解卡。
class PracticeChatScreen extends ConsumerStatefulWidget {
  const PracticeChatScreen({super.key, this.startProfileId, this.quote});

  /// 圖鑑點卡入口：帶 profileId 進場時由本頁發起開局（續玩或免費開新局）。
  /// 開局必須由本頁（controller 唯一 watcher）發起：controller 是 autoDispose，
  /// 若在圖鑑頁先 read+seed，導航間隙零 listener 會被 dispose、seed 全丟。
  final String? startProfileId;

  /// 從她的貼文按 ✈︎ 進來帶的那則（生活圈規格 9.2，PR-9c）；路由已確認是 [startProfileId]
  /// 這位她的貼文。
  final PracticeChatQuote? quote;

  @override
  ConsumerState<PracticeChatScreen> createState() => _PracticeChatScreenState();
}

class _BoundAppliedHintDraft {
  const _BoundAppliedHintDraft({
    required this.reply,
    required this.sessionId,
    required this.aiReplyCount,
  });

  final PracticeHintReply reply;
  final String sessionId;
  final int aiReplyCount;

  bool matches(PracticeChatState state) =>
      sessionId == state.sessionId && aiReplyCount == state.aiReplyCount;
}

class _PracticeChatScreenState extends ConsumerState<PracticeChatScreen> {
  final _controller = TextEditingController();
  final _inputFocusNode = FocusNode();
  late final _scrollController =
      ScrollController(onAttach: _openChatListAtBottom);

  /// 最後一次捲動停在她最後那一則。鍵盤或提醒把對話擠矮時位置不會自己跟上，靠它知道本來在看哪裡。
  bool _atLastReply = true;

  /// 上一次打開時停到最下面的那一欄聊天（它的捲動狀態）。
  ScrollContext? _chatListOpenedAtBottom;
  _BoundAppliedHintDraft? _appliedHintDraft;

  // Game 教學卡本場只檢查一次（彈過或已確認 seen 就不再彈）；async gap 前
  // 先佔位，避免 listener 與 post-frame 兩條觸發路徑重入雙彈。
  bool _gameIntroChecked = false;

  /// 已按「開始和她聊」進到對話框的場次 id。存 sessionId 而不是 bool：翻新一位、
  /// 續玩開新場、還原別場都會換 id，畫面自動退回資料卡首屏，不必再補 reset。
  String? _chatOpenedSessionId;

  /// 從動態私訊進來（帶引用）：AI 資料同意改在按「開始和她聊」時問，Game 教學卡等送出
  /// 第一則之後才跳（9.2 第 1 點；只改這條路，Bruce 選定）。之後從右上「最近練習」選了一場
  /// 就算一般進來，照一般的時機（#173 主審第 1 輪 P2）。
  late bool _fromCircleQuote = widget.quote != null;

  /// 帶引用進來時接手引用的 controller：這一頁離開時請它丟掉還沒送出的引用。
  PracticeChatController? _quoteController;

  /// 這一頁正式按提示時的 controller：這一頁離開時告訴它（[PracticeChatController.leaveChatPage]）。
  PracticeChatController? _hintController;

  /// 開新的一段之前正在等帳號進度（[_openWhenAccountKnown]）。
  bool _preparing = false;

  /// 每等一次加一：換了帳號之後，晚回來的那一次不算。
  int _accountRun = 0;

  /// 正在從資料卡進對話框（可能在等他同意）：連點只算一次。
  bool _startingChat = false;

  /// 聊天室的三個提醒（第 16、17、18 幕），一次最多一個。
  late final _cues = PracticeGuideCueSession(
    () => ref.read(practiceGuideProvider.notifier),
  )..addListener(_onCueChanged);

  /// 提醒講的是哪一場的第幾則回覆：換了場、又多了一則就過期。
  ({String sessionId, int aiReplyCount})? _cueTurn;

  /// 她這則回覆還在一顆一顆跳出來，跳完才講解。
  Timer? _replyRevealing;

  /// 現在有幾則回覆還在一顆一顆跳：泡泡自己加減，溫度計等它回到 0 才換成這一輪的結果。
  final _repliesRevealing = ValueNotifier<int>(0);

  /// 沒有提醒時，對話那一塊有多高：連一句話都放不下就先等。
  double _chatRoom = 0;

  /// 第 16 幕排成一整塊（有插畫）；放不下就縮成對象列裡的一句。照上一次排版量到的高度決定。
  bool _avatarCueAsBlock = true;

  /// 這一頁在最上面（沒有被簡介、確認視窗或別頁蓋住）。
  bool _onTop = true;

  /// 「提示」鈕的位置：第 18 幕的尖角指著它。
  final _hintButtonKey = GlobalKey();

  /// 輸入框上一次的內容，跟它比才知道是不是真的被改了。
  TextEditingValue _lastInput = TextEditingValue.empty;
  bool _settingInput = false;

  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _controller.addListener(_onInputChanged);
    _scrollController.addListener(_onChatScrolled);
    _lifecycle = AppLifecycleListener(onResume: _onAppResumed);
    final startProfileId = widget.startProfileId;
    if (startProfileId != null) {
      // 必須 post-frame：riverpod 禁止 build 期間同步改 provider state；
      // 此時首幀的 watch 已掛上 listener，controller 不會再被 autoDispose。
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _openEntry(startProfileId);
      });
    } else {
      // 一般進來（不是從她的貼文）：上一個入口沒送出的引用不帶過來（9.2「沒送就丟」）。關卡沒放行時不建
      // 控制器（#176 主審第 1 輪 P1-1）：關卡一變控制器就整個重建，新的那一個本來就沒有引用。
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        if (!ref.read(practiceDataGateProvider).access.isReady) return;
        ref.read(practiceChatControllerProvider.notifier).dropUnsentQuote();
      });
    }
    // 草稿還原路徑：進場時 learningMode 可能已經是 game（首幀就成立，
    // ref.listen 等不到轉變事件），post-frame 補一次檢查。
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _maybeShowGameIntro();
    });
  }

  /// 帶著她的 id 進來：接回原本那一段直接開；要開新的一段，先讀好帳號進度。
  void _openEntry(String profileId) {
    // 練習室資料關卡還沒放行（剛換帳號、整理中、清不掉）就不開：那時的控制器讀不到手機上的資料、也不送
    // 請求，開了只會是空的一場（#176 主審第 1 輪）。從她的貼文帶引用進來也一樣：這次的引用不帶，關卡放行時
    // 這一頁改成一般進來（[_resetForPracticeDataChange]）。
    final access = ref.read(practiceDataGateProvider).access;
    if (!access.isReady) return;
    final quote = widget.quote;
    // 按 ✈︎ 時畫面上那份動態的帳號（[PracticeChatQuote.owner]）跟練習室資料的主人（關卡放行的那一個，就是現在
    // 登入的人）一樣，才接手那則（#243）。沒有啟動關卡的環境（測試）兩邊都是 null。
    // 按 ✈︎ 之後、接手之前換了帳號（那則是上一個帳號動態上的）：不帶，照一般進來，同意與教學的時機也照
    // 一般的（同私訊引用關了）。
    if (quote != null && quote.owner != access.ownerId) {
      setState(() => _fromCircleQuote = false);
    }
    void open() {
      if (quote != null && _fromCircleQuote) {
        _openFromCircleQuote(profileId, quote);
        return;
      }
      ref
          .read(practiceChatControllerProvider.notifier)
          .startSessionWithProfile(profileId);
    }

    final startsNew = ref
        .read(practiceChatControllerProvider.notifier)
        .entryStartsNewConversation(
          profileId: profileId,
          fromCircleQuote: _fromCircleQuote,
          isPaid: ref.read(subscriptionProvider).isPremium,
        );
    if (startsNew) {
      _openWhenAccountKnown(open);
    } else {
      open();
    }
  }

  /// 開新的一段之前先知道這個帳號聊成功過沒有：第一局固定一般難度、新手模式。通常手上就有，直接 [open]；要問
  /// 伺服器就先顯示準備中，不先露出可以選的設定。最多等 [kPracticeGuideRefreshWait]，問不到就照沒有首局引導開；還沒
  /// 確認伺服器開著首局引導時不等。
  void _openWhenAccountKnown(VoidCallback open) {
    if (ref.read(practiceGuideProvider.notifier).readyForNewConversation()) {
      open();
    } else {
      unawaited(_prepareAccount(open));
    }
  }

  Future<void> _prepareAccount(VoidCallback open) async {
    final run = ++_accountRun;
    setState(() => _preparing = true);
    final account =
        await ref.read(practiceGuideProvider.notifier).prepareNewConversation();
    if (!mounted || run != _accountRun) return;
    setState(() => _preparing = false);
    if (account is PracticeGuideAccountUnknown) return; // 換了帳號：那是上一個人點的。
    open();
    unawaited(_maybeShowGameIntro());
  }

  /// 回到前景：別台可能剛聊成功或看過提醒，更新一次帳號進度。
  void _onAppResumed() {
    if (!ref.read(practiceDataGateProvider).access.isReady) return;
    ref.read(practiceGuideProvider.notifier).refresh();
    _checkCue();
  }

  /// 開啟 Game 教學卡；Free 帳號附訂閱鈎子，點「查看方案」導付費牆。
  /// 非 SR（鎖定）也開得了：CTA 分流見 sheet；已訂閱點「去圖鑑翻牌」導圖鑑。
  /// 任何路徑看過即 markSeen（首次自動彈與鎖定點擊共用這條）。
  Future<void> _openGameIntroSheet() async {
    final isPremium = ref.read(subscriptionProvider).isPremium;
    final locked = !ref.read(practiceChatControllerProvider).canUseGameMode;
    // async gap 後可能已 unmount，store 先取好再 await。
    final store = ref.read(practiceGameIntroStoreProvider);
    final result = await showPracticeGameIntroSheet(
      context,
      showUpgradeHook: !isPremium,
      locked: locked,
    );
    await store.markSeen();
    if (!mounted) return;
    if (result == PracticeGameIntroResult.viewPlans) {
      context.push('/paywall');
    } else if (result == PracticeGameIntroResult.goDraw) {
      context.push('/practice-collection');
    }
  }

  /// 首次進入 Game（手動選到或草稿還原）且未看過教學卡 → 彈一次。
  /// CTA／滑掉／點外面關閉都算看過（sheet future resolve 後 markSeen）。
  ///
  /// 從動態私訊進來時改成送出第一則、她回了之後才跳（[afterFirstSend]），不擋在他回貼文
  /// 之前；這條路上進場與切到 Game 都不跳（右上的說明鈕照樣能看）。
  Future<void> _maybeShowGameIntro({bool afterFirstSend = false}) async {
    if (_gameIntroChecked) return;
    if (_fromCircleQuote && !afterFirstSend) return;
    // 練習室資料關卡沒放行時不建聊天控制器；放行之後由 [_resetForPracticeDataChange] 再檢查一次。
    if (!ref.read(practiceDataGateProvider).access.isReady) return;
    // 還在等帳號進度才能開局：先不跳，開好再檢查一次（[_prepareAccount]）。
    if (_preparing) return;
    final state = ref.read(practiceChatControllerProvider);
    if (state.learningMode != PracticeLearningMode.game ||
        (!afterFirstSend && state.messages.isNotEmpty)) {
      return;
    }
    _gameIntroChecked = true;
    final store = ref.read(practiceGameIntroStoreProvider);
    if (await store.isSeen()) return;
    if (!mounted) return;
    // async gap 後模式可能已被切走：讓下一次進 game 再觸發。
    if (ref.read(practiceChatControllerProvider).learningMode !=
        PracticeLearningMode.game) {
      _gameIntroChecked = false;
      return;
    }
    await _openGameIntroSheet();
  }

  @override
  void dispose() {
    // 從她的貼文進來的這一頁離開了：還沒送出的引用就丟（9.2「沒送就丟」）。dispose 裡不能
    // 同步改 provider，等這一幀收完再丟；controller 已經收掉就不用（它自己會看）。
    final quoteController = _quoteController;
    if (quoteController != null) {
      scheduleMicrotask(() => quoteController.leaveCircleQuote(this));
    }
    // 這一頁按的提示還在路上：帶著引用的那一發回來不再顯示（#173 主審第 3 輪 P1）。只改 controller
    // 自己的欄位、不動 state，這裡直接叫。
    _hintController?.leaveChatPage(this);
    _lifecycle.dispose();
    _replyRevealing?.cancel();
    _repliesRevealing.dispose();
    _cues.dispose();
    _controller.dispose();
    _inputFocusNode.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  /// 首屏 CTA：一記強震（Eric 指定強烈觸覺）後直接進對話框——訊息還是空的，
  /// 白底對話框先掛「你們怎麼認識的」，並把游標送進輸入列，讓使用者不必再點
  /// 一次就能打第一句。
  void _openChat(String sessionId) {
    unawaited(AppHaptics.strong());
    setState(() => _chatOpenedSessionId = sessionId);
    _inputFocusNode.requestFocus();
    _guideChatOpened();
  }

  /// 「開始和她聊」。從動態私訊進來時先問 AI 資料同意（還沒同意過才問）：不同意就留在資料卡，
  /// 之後送出時照舊會再問（9.2 第 1 點）。
  Future<void> _startChatFromCta(String sessionId) async {
    if (_startingChat || _chatOpenedSessionId == sessionId) return;
    _startingChat = true;
    try {
      if (_fromCircleQuote && !await _ensurePracticeConsent()) return;
      if (ref.read(practiceChatControllerProvider).sessionId != sessionId) {
        return;
      }
      _openChat(sessionId);
    } finally {
      _startingChat = false;
    }
  }

  /// 從她的貼文按 ✈︎ 進來（9.2 第 1 點）：接回或續聊直接進對話框（訊息還在），開新的一場
  /// 先看資料卡，接回的那場已經聊不了時跳小視窗。
  void _openFromCircleQuote(String profileId, PracticeChatQuote quote) {
    final controller = ref.read(practiceChatControllerProvider.notifier);
    _quoteController = controller;
    final result = controller.openFromCircleQuote(
      profileId: profileId,
      quote: quote,
      isPaid: ref.read(subscriptionProvider).isPremium,
      entryOwner: this,
    );
    if (result == PracticeCircleQuoteOpen.ordinary) {
      // 進來之前私訊引用關了：照一般進來，同意與教學的時機也照一般的（#173 主審第 1 輪 P2）。
      setState(() => _fromCircleQuote = false);
      return;
    }
    if (result == PracticeCircleQuoteOpen.resumedEnded) {
      unawaited(
        _offerFreshSessionForQuote(
          quote,
          sessionId: ref.read(practiceChatControllerProvider).sessionId,
        ),
      );
    }
  }

  /// 接回的那場已聊滿、被她封鎖或已結束：問他要開新的一場回這則，還是先看上一場的拆解。
  /// 點外面關掉就留在上一場（引用停著，看完拆解後續聊或重新開始時跟著帶過去；被她封鎖的
  /// 那場沒有續聊）。
  Future<void> _offerFreshSessionForQuote(
    PracticeChatQuote quote, {
    required String sessionId,
  }) async {
    final isFree = ref.read(subscriptionProvider).isFreeUser;
    final trial = isFree ? await practiceTrialStatusNow(ref) : null;
    if (!mounted || !_stillOnQuoteEntry(sessionId)) return;
    final state = ref.read(practiceChatControllerProvider);
    final choice = await showDialog<_QuoteEndedChoice>(
      context: context,
      builder: (dialogContext) => _QuoteEndedDialog(
        reason: practiceQuoteEndedReason(state),
        freshLabel: '開新的一場回這則${_freshSessionCost(isFree, trial)}',
        canDebrief: state.canDebrief,
      ),
    );
    if (!mounted || choice == null) return;
    if (ref.read(practiceChatControllerProvider).sessionId != sessionId) return;
    switch (choice) {
      case _QuoteEndedChoice.startFresh:
        final block = await practiceTrialBlockNow(ref);
        // 第二次等場次也一樣（#173 主審第 1 輪 P2）：說明與新的一場都不出現在錯的地方。
        if (!mounted || !_stillOnQuoteEntry(sessionId)) return;
        if (block != PracticeTrialBlock.none) {
          await showPracticeTrialUsedUpSheet(context, block: block);
          return;
        }
        _openWhenAccountKnown(() {
          ref
              .read(practiceChatControllerProvider.notifier)
              .startFreshFromCircleQuote(quote);
          ref.invalidate(practiceFreeTrialStatusProvider);
        });
      case _QuoteEndedChoice.debrief:
        await _endPractice();
    }
  }

  /// 等場次回來後，這一頁還停在帶引用進來的那一場：場次沒換（例如從最近練習接回別場）、
  /// 沒從最近練習改成一般進來、上面也沒疊別的頁（例如說明卡的「查看方案」、最近練習）。
  bool _stillOnQuoteEntry(String sessionId) {
    if (!mounted || !_fromCircleQuote) return false;
    if (ref.read(practiceChatControllerProvider).sessionId != sessionId) {
      return false;
    }
    return ModalRoute.of(context)?.isCurrent != false;
  }

  /// 開新的一場要花什麼：免費試玩在算場次時是 1 場（同拆解後的「重新開始」），其他是 1 則；
  /// 免費用戶查不到場次時不寫。
  static String _freshSessionCost(bool isFree, PracticeFreeTrialStatus? trial) {
    if (trial != null && trial.enforced) return '（用掉 1 場）';
    if (isFree && trial == null) return '';
    return '（扣 1 則）';
  }

  void _openQuotePreview(PracticeChatQuote quote) {
    _inputFocusNode.unfocus();
    unawaited(
      showPracticeChatQuotePreview(
        context,
        quote: quote,
        girl: ref.read(practiceChatControllerProvider).girl,
      ),
    );
  }

  Future<void> _send() async {
    // 分則鐵律（2026-08-11）：輸入框裡的換行代表「連發 2-3 則短訊」，畫面上會
    // 拆成多顆泡（見 _Bubble），但送出去**永遠是一則訊息、一個 turn、一次請求、
    // 扣一次額度**。絕不可以改成迴圈送 N 次——那會扣 N 次額度、讓她回 N 次，
    // 而且本地索引會和 request.turns 索引錯開，appliedHintTurns[].turnIndex
    // 一錯，debrief 的「你有照提示做」就會歸錯人。
    final text = _controller.text.trim();
    if (text.isEmpty) return;
    // 練習對話會送到 DeepSeek／Anthropic 生成模擬對象回覆，首次須取得第三方 AI
    // 資料使用同意（練習室獨立一把 key）。不同意則保留輸入、不送出、不扣額度。
    if (!await _ensurePracticeConsent()) return;
    final currentState = ref.read(practiceChatControllerProvider);
    final boundDraft = _appliedHintDraft;
    final appliedHintDraft =
        boundDraft?.matches(currentState) == true ? boundDraft!.reply : null;
    final appliedHintType = appliedHintDraft?.type;
    final appliedHintText = appliedHintDraft?.text.trim();
    final appliedHintRequestId = appliedHintDraft?.hintRequestId;
    final appliedHintDecision = appliedHintDraft?.decision;
    _controller.clear();
    AppHaptics.light();
    await ref.read(practiceChatControllerProvider.notifier).sendMessage(
          text,
          appliedHintType: appliedHintType,
          appliedHintText: appliedHintText,
          appliedHintRequestId: appliedHintRequestId,
          appliedHintDecision: appliedHintDecision,
        );
    if (!mounted) return;
    final nextState = ref.read(practiceChatControllerProvider);
    final restoredSameText = nextState.restoreText == text;
    _appliedHintDraft =
        restoredSameText && boundDraft?.matches(nextState) == true
            ? boundDraft
            : null;
    // 從動態私訊進來：這一場第一則送出、她回了，才跳 Game 教學卡（9.2 第 1 點）。
    if (_fromCircleQuote &&
        currentState.aiReplyCount == 0 &&
        nextState.sessionId == currentState.sessionId &&
        nextState.aiReplyCount > 0 &&
        nextState.learningMode == PracticeLearningMode.game) {
      _inputFocusNode.unfocus();
      unawaited(_maybeShowGameIntro(afterFirstSend: true));
    }
  }

  /// 練習室三個會把對話內容送出去的入口（送出、提示、拆解卡）共用的同意閘。
  /// 拆解卡也要過：續聊舊場次（同意前或舊版同意時聊的）可以不送新訊息直接按
  /// 拆解，整段對話會送去 Anthropic 產生拆解卡。
  Future<bool> _ensurePracticeConsent() async {
    final consented = await AiDataSharingConsent.ensure(
      context,
      featureLabel: 'AI 實戰練習室',
      consentKey: AiDataSharingConsent.practiceConsentKey,
      destinationLabel: AiDataSharingConsent.practiceDestinationLabel,
      dataDescription: AiDataSharingConsent.practiceDataDescription,
      purposeText: AiDataSharingConsent.practicePurposeText,
    );
    return consented && mounted;
  }

  Future<void> _requestHint() async {
    _hideShownCue();
    _inputFocusNode.unfocus();
    if (!await _ensurePracticeConsent()) return;
    final controller = ref.read(practiceChatControllerProvider.notifier);
    _hintController = controller;
    controller.requestHint(page: this);
  }

  Future<void> _endPractice() async {
    if (!await _ensurePracticeConsent()) return;
    await ref.read(practiceChatControllerProvider.notifier).endPractice();
  }

  /// Free 重新認識同一位：開新的一場，第一次回覆成功才算 1 場。
  void _restartSamePartner() {
    final profileId = ref.read(practiceChatControllerProvider).girl?.profileId;
    if (profileId == null) return;
    _openWhenAccountKnown(() {
      ref
          .read(practiceChatControllerProvider.notifier)
          .startFreshSessionWithProfile(profileId);
      ref.invalidate(practiceFreeTrialStatusProvider);
    });
  }

  /// 續聊同一位：付費才放行；Free 由 controller 觸發付費牆（不動 transcript）。
  void _continueSamePartner() {
    final isPaid = ref.read(subscriptionProvider).isPremium;
    ref
        .read(practiceChatControllerProvider.notifier)
        .continueWithSamePartner(isPaid: isPaid);
  }

  // ── 首局引導 ──────────────────────────────────────────────────────

  /// 資料卡上的「下一步」：只換到指著開聊鈕的那一步，不開聊、不送訊息。
  void _onGuideNext() {
    final state = ref.read(practiceChatControllerProvider);
    if (_setupStep(state) != PracticeGuideStep.setup) return;
    ref
        .read(practiceGuideProvider.notifier)
        .advanceSetup(PracticeGuideSetupStep.start);
    _precachePose(PracticeGuideStep.avatar);
    _announce(
      PracticeSetupGuide.speech(
        PracticeGuideStep.start,
        state.girl!.displayName,
      ),
    );
  }

  PracticeGuideStep? _setupStep(PracticeChatState state) => practiceSetupStep(
        firstSetupLocked: state.firstSetupLocked,
        progress: ref.read(practiceGuideProvider).progress,
      );

  /// 對話框真的打開了：資料卡的兩步走完；第一次進來再指一下大頭貼（第 16 幕）。
  void _guideChatOpened() {
    final state = ref.read(practiceChatControllerProvider);
    final guide = ref.read(practiceGuideProvider.notifier);
    if (_setupStep(state) != null) {
      guide.advanceSetup(PracticeGuideSetupStep.done);
    }
    _offerAvatarCue(state);
    // 還沒確認伺服器開著首局引導：再問一次，趕在第一則之前。
    if (guide.account is! PracticeGuideAccountReady) guide.refresh();
  }

  void _offerAvatarCue(PracticeChatState state) {
    if (practiceAvatarCueDue(
      firstSetupLocked: state.firstSetupLocked,
      startedChatting: state.messages.isNotEmpty,
      progress: ref.read(practiceGuideProvider).progress,
    )) {
      _offerCue(PracticeGuideCue.avatar, state);
    }
  }

  /// 剛確認的一回合要講解溫度計或提示（第 17、18 幕）：她這則回覆全部跳出來之後再顯示。
  void _onTurnCue(PracticeGuideTurnCue next) {
    final state = ref.read(practiceChatControllerProvider);
    if (state.sessionId != next.turn.sessionId || state.messages.isEmpty) {
      return;
    }
    final parts = _splitBubbles(state.messages.last.text).length;
    _replyRevealing?.cancel();
    _replyRevealing = parts < 2
        ? null
        : Timer(Duration(seconds: parts - 1), () {
            if (mounted) setState(() {});
          });
    _offerCue(next.cue, state);
  }

  void _offerCue(PracticeGuideCue cue, PracticeChatState state) {
    _cueTurn = (
      sessionId: state.sessionId,
      aiReplyCount: state.aiReplyCount,
    );
    _precachePose(practiceGuideStepOf(cue));
    // 重畫一次：畫完就看現在適不適合顯示（[_checkCue]）。
    setState(() => _cues.offer(cue));
  }

  /// 每次畫完看一次等著的（或正在顯示的）提醒還適不適用。
  void _checkCue() {
    final cue = _cues.current;
    final turn = _cueTurn;
    if (!mounted || cue == null || turn == null) return;
    final state = ref.read(practiceChatControllerProvider);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _cues.update(
      practiceCueFit(
        sameConversationTurn: state.sessionId == turn.sessionId &&
            state.aiReplyCount == turn.aiReplyCount,
        userMovedOn: state.isSending ||
            (cue != PracticeGuideCue.avatar && _controller.text.isNotEmpty),
        ended: state.ended ||
            state.sessionComplete ||
            state.isDebriefing ||
            state.debrief != null,
        blocked: state.partnerBlocked,
        targetUsable: switch (cue) {
          PracticeGuideCue.avatar => state.messages.isEmpty,
          PracticeGuideCue.temperature => state.isBeginnerMode,
          PracticeGuideCue.hint => _hintCueUsable(state),
        },
        foreground: _onTop &&
            (lifecycle == null || lifecycle == AppLifecycleState.resumed),
        targetBusy: (_replyRevealing?.isActive ?? false) ||
            state.isHintLoading ||
            state.isPersistingTurn ||
            (cue != PracticeGuideCue.avatar &&
                _cues.visible == null &&
                _chatRoom < _BarCue.minRoomOf(context)),
      ),
    );
  }

  /// 「提示」鈕真的按得動、額度也夠，而且這個帳號還沒用過：第 18 幕才指它。
  bool _hintCueUsable(PracticeChatState state) {
    final subscription = ref.read(subscriptionProvider);
    final used = ref.read(practiceGuideProvider).progress?.hasUsedHint ?? false;
    return state.isBeginnerMode &&
        _canPressHint(state) &&
        !used &&
        !state.quotaExceeded &&
        subscription.dailyRemaining > 0 &&
        subscription.monthlyRemaining > 0;
  }

  void _onCueChanged() {
    if (!mounted) return;
    // 第 17、18 幕講的就是她剛回的那則：出現時回到那裡（[_keepLastReplyInView]）。
    if (_cueAboutLastReply) _atLastReply = true;
    setState(() {});
  }

  /// 正在顯示的是第 17 或 18 幕。
  bool get _cueAboutLastReply => switch (_cues.visible) {
        PracticeGuideCue.temperature || PracticeGuideCue.hint => true,
        PracticeGuideCue.avatar || null => false,
      };

  void _onChatScrolled() {
    if (!_scrollController.hasClients) return;
    _atLastReply = _scrollController.position.extentAfter < 24;
  }

  /// 提醒排進頁面、鍵盤升起都會把對話擠矮；講解她這則回覆時，它要一直看得到。
  void _keepLastReplyInView() {
    if (!_cueAboutLastReply || !_atLastReply || !_scrollController.hasClients) {
      return;
    }
    final position = _scrollController.position;
    if (position.extentAfter > 0) position.jumpTo(position.maxScrollExtent);
  }

  /// 提醒真的出現在畫面上了：記下看過，也請讀屏念出來（不搶走輸入框的焦點）。
  void _onCueShown(PracticeGuideCue cue, String girlName) {
    if (!mounted || _cues.visible != cue || !_cues.reportShown()) return;
    _announce(practiceGuideCueSpeech(cue, girlName));
  }

  /// 玩家按了大頭貼或「提示」：顯示中的提醒先收起，他按的那一下照樣算數。還沒顯示的留著。
  void _hideShownCue() {
    if (_cues.visible != null) _cues.dismiss();
  }

  /// 玩家真的動了輸入框（打字、貼上、注音組字）就收起提醒。自動聚焦、移動游標不算，程式自己清空或還原的也
  /// 不算（[_setInput]）。
  void _onInputChanged() {
    final value = _controller.value;
    final edited = value.text != _lastInput.text ||
        (value.composing != _lastInput.composing &&
            !value.composing.isCollapsed);
    _lastInput = value;
    if (edited && !_settingInput) _cues.dismiss();
  }

  /// 程式自己換掉輸入框的字：新的一輪清空、沒送成的還回去。
  void _setInput(String text) {
    _settingInput = true;
    if (text.isEmpty) {
      _controller.clear();
    } else {
      _controller.text = text;
    }
    _settingInput = false;
  }

  void _announce(String message) {
    if (!MediaQuery.supportsAnnounceOf(context)) return;
    SemanticsService.sendAnnouncement(
      View.of(context),
      message,
      Directionality.of(context),
    );
  }

  /// 先載好下一張 Sydney，出現時不會空一下。載不到也不影響聊天。
  void _precachePose(PracticeGuideStep step) => unawaited(
        precacheImage(
          AssetImage(practiceGuidePose(step).assetPath),
          context,
          onError: (_, __) {},
        ),
      );

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scrollController.hasClients) return;
      _scrollController.animateTo(
        _scrollController.position.maxScrollExtent,
        duration: AppMotion.scroll,
        curve: AppMotion.easeOut,
      );
    });
  }

  /// 聊天那一欄剛出現（一打開就是聊過的一場、關卡放行後重建）：直接停在最下面，先看到最新的幾則。
  /// 之後有新訊息由 [_scrollToBottom] 捲。同一欄因為主題或手勢設定換掉捲動位置時也會再掛上一次，
  /// 那時使用者可能正往上捲在看，留在原位。
  void _openChatListAtBottom(ScrollPosition position) {
    if (identical(position.context, _chatListOpenedAtBottom)) return;
    _chatListOpenedAtBottom = position.context;
    _jumpToBottomAfterLayout(position, alignsLeft: 3);
  }

  /// 清單只排好畫面上那幾則，最下面在哪是估的；跳過去之後排出真的最後幾則，下一格再對齊，最多三次。
  /// 已經在最下面就停：沒跳就不會有下一格，留著不停會等到使用者自己滑的那一格，把他拉回最下面。
  void _jumpToBottomAfterLayout(
    ScrollPosition position, {
    required int alignsLeft,
  }) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      // 這一欄在 LayoutBuilder 裡、排版時才建，到這裡已經排好；捲動位置換掉了或還沒排好就不動。
      if (!mounted ||
          !_scrollController.positions.contains(position) ||
          !position.hasContentDimensions) {
        return;
      }
      final bottom = position.maxScrollExtent;
      if (position.pixels >= bottom) return;
      position.jumpTo(bottom);
      if (alignsLeft > 1) {
        _jumpToBottomAfterLayout(position, alignsLeft: alignsLeft - 1);
      }
    });
  }

  /// 練習室資料關卡換了狀態（換帳號、開始整理、整理好、清不掉）：畫面上這一場的暫存（輸入框、套用的提示、
  /// 已開聊）不留給下一個控制器（#176 主審第 1 輪 P1-3）。「最近練習」與回顧頁由 [PracticeDataBoundRoute]
  /// 自己關掉。放行之後換了一個控制器，像剛進畫面一樣再檢查一次要不要彈 Game 教學卡。
  void _resetForPracticeDataChange(PracticeDataAccess next) {
    _appliedHintDraft = null;
    _chatOpenedSessionId = null;
    _setInput('');
    _accountRun++;
    _preparing = false;
    _cues.dismiss();
    _gameIntroChecked = false;
    // 帶進來的引用跟著上一個控制器走了：之後這一頁照一般進來的（同意與教學的時機也是）。
    _fromCircleQuote = false;
    _quoteController = null;
    if (!next.isReady) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _maybeShowGameIntro();
    });
  }

  /// 聊天路由確認返回成功（#173 主審第 4 輪 P1）：路由接受返回之後，這一頁還要等退場動畫跑完才
  /// [dispose]，提示剛好在這段時間回來也算離開了，現在就撤銷這一頁按的、還在路上的提示的顯示資格。
  /// [dispose] 裡的那一次留著，給不經返回的移除路徑補位（例如上面蓋著別頁時整疊換掉）。
  void _onChatRoutePopInvoked(bool didPop, Object? result) {
    if (!didPop) return;
    _hintController?.leaveChatPage(this);
  }

  @override
  Widget build(BuildContext context) {
    _onTop = ModalRoute.of(context)?.isCurrent ?? true;
    return PopScope<Object?>(
      onPopInvokedWithResult: _onChatRoutePopInvoked,
      child: _buildPage(context),
    );
  }

  Widget _buildPage(BuildContext context) {
    final access = ref.watch(practiceDataAccessProvider);
    ref.listen<PracticeDataAccess>(practiceDataAccessProvider, (prev, next) {
      if (prev?.generation != next.generation) {
        _resetForPracticeDataChange(next);
      }
    });
    // 關卡沒放行（整理中、清不掉、沒有人登入）：不建聊天控制器、不讀手機上的練習資料，只顯示整理中或
    // ［再試一次］（#176 主審第 1 輪 P1-1）。
    if (!access.isReady) {
      return PracticeDataGateView(title: 'AI 實戰練習室', access: access);
    }
    final state = ref.watch(practiceChatControllerProvider);
    // 錯誤橫幅的額度說法照目前方案組（Onboarding 第 3 步補）。
    final tier = ref.watch(subscriptionProvider.select((s) => s.tier));

    // 訊息變動或開始等待 → 捲到底。
    // 這一場開始算 1 場、或被試玩上限擋下時，場次都變了，要重查（ADR #62）。
    ref.listen(
      practiceChatControllerProvider.select(
        (state) => (state.aiReplyCount > 0, state.trialBlock),
      ),
      (prev, next) {
        if (prev != next) ref.invalidate(practiceFreeTrialStatusProvider);
      },
    );
    // 升級成付費後，畫面不能還留著試玩用完。
    ref.listen(
      subscriptionProvider.select((subscription) => subscription.isFreeUser),
      (wasFree, isFree) {
        if (wasFree == true && !isFree) {
          ref
              .read(practiceChatControllerProvider.notifier)
              .clearFreeTrialBlock();
        }
      },
    );
    ref.listen(practiceChatControllerProvider, (prev, next) {
      final turnChanged = prev != null &&
          (prev.sessionId != next.sessionId ||
              prev.aiReplyCount != next.aiReplyCount ||
              prev.messages.length != next.messages.length);
      if (turnChanged) {
        _appliedHintDraft = null;
        _setInput('');
      }
      // 換到另一場（「最近練習」、圖鑑接回）也捲到最下面：兩場則數一樣時，只看則數不會捲，
      // 畫面會停在上一場捲到的位置。
      if (prev?.sessionId != next.sessionId ||
          prev?.messages.length != next.messages.length ||
          prev?.isSending != next.isSending ||
          prev?.debrief != next.debrief) {
        _scrollToBottom();
      }
      // 失敗時把使用者剛打的字還回輸入列。
      if (next.restoreText != null &&
          next.restoreText != prev?.restoreText &&
          _controller.text.isEmpty) {
        _setInput(next.restoreText!);
      }
      // 帳號進度晚一步才到、這一段補成首局時，對話框已經打開了：還沒打字就現在指大頭貼（第 16 幕）。
      if (prev?.firstSetupLocked != true &&
          next.firstSetupLocked == true &&
          _chatOpenedSessionId == next.sessionId &&
          _controller.text.isEmpty) {
        _offerAvatarCue(next);
      }
      // 切到 Game（手動選或草稿還原補水）→ 首次教學卡。
      if (next.learningMode == PracticeLearningMode.game &&
          prev?.learningMode != PracticeLearningMode.game) {
        _maybeShowGameIntro();
      }
    });

    ref.listen(practiceGuideProvider.select((guide) => guide.turnCue),
        (_, next) {
      if (next != null) _onTurnCue(next);
    });
    final guideProgress =
        ref.watch(practiceGuideProvider.select((guide) => guide.progress));

    // 首屏＝資料卡：還沒按「開始和她聊」而且一則訊息都還沒送出。按下 CTA 後
    // 即使 messages 仍是空的也算已開聊，畫面換成 compact header ＋ 對話框。
    final showOpeningProfile =
        state.messages.isEmpty && _chatOpenedSessionId != state.sessionId;

    // 要開新的一段、正在等帳號進度：不先露出可以選的設定，返回照常。
    if (_preparing) {
      return const PracticeHoldView(
        key: ValueKey('practice-account-hold'),
        title: 'AI 實戰練習室',
        waiting: '正在準備這一局…',
      );
    }

    final setupStep = showOpeningProfile && PracticeSetupGuide.fits(context)
        ? practiceSetupStep(
            firstSetupLocked: state.firstSetupLocked,
            progress: guideProgress,
          )
        : null;
    final cue = _cues.visible;
    // 從動態私訊進來、開新的一場：資料卡寫這場會用掉 1 場（9.2 第 1 點）。只在資料卡上看。
    final heroTrial = _fromCircleQuote && showOpeningProfile
        ? ref.watch(practiceFreeTrialStatusProvider).valueOrNull
        : null;

    // 尚未翻牌（locked / drawing / error）：不顯示任何對象，只給翻牌入口。
    final Widget content;
    final shouldShowLockedEntry = !state.isRevealed && state.girl == null;
    if (shouldShowLockedEntry) {
      content = BrandScaffold(
        title: 'AI 實戰練習室',
        actions: [
          IconButton(
            icon: const Icon(Icons.history),
            tooltip: '最近練習',
            onPressed: () => _openHistory(context),
          ),
        ],
        resizeToAvoidBottomInset: true,
        body: _PracticeLockedEntry(state: state),
      );
    } else {
      final girlName = state.girl!.displayName;
      Widget barCue(PracticeGuideCue cue, {GlobalKey? target}) => _BarCue(
            cue: cue,
            girlName: girlName,
            target: target,
            onDismiss: _cues.dismiss,
            onShown: () => _onCueShown(cue, girlName),
          );
      final main = showOpeningProfile
          ? _buildOpening(
              state,
              setupStep,
              trialLine: practiceQuoteTrialLine(heroTrial),
            )
          : _buildChat(state, cue);
      final errorBanner = state.errorMessage == null
          ? null
          : _ErrorBanner(
              // 共用額度用完的說法在顯示時照目前方案組（Onboarding 第 3 步補，跟開場
              // 救星、新話題同一個做法）：伺服器 429 那句不分方案（本月那句沒寫恢復
              // 時間、Essential 也被叫去升級），不拿來顯示。本月或今日照伺服器說的。
              // 試玩場次用完時額度可能還有剩，不能說成額度不足。
              message: state.quotaExceeded &&
                      state.trialBlock == PracticeTrialBlock.none
                  ? quotaShortMessage(
                      tier: tier,
                      isMonthly: state.quotaExceededMonthly,
                      feature: '練習',
                    )
                  : state.errorMessage!,
              // Essential 已經是最高方案：鈕寫「查看方案」，不叫他升級（同分析、教練）。
              upgradeLabel: canUpgradeQuota(tier) ? '升級' : '查看方案',
              showUpgrade: state.quotaExceeded ||
                  state.upgradeRequired ||
                  state.drawUpgradeRequired ||
                  state.drawQuotaExceeded,
              // 翻牌撞牆才帶翻牌入口（Onboarding 第 2 步）；共用額度用完、續聊被擋
              // 照舊一般入口。兩種旗標同時在（送訊息失敗會沿用先前的翻牌旗標）
              // 時也走一般入口：只有確定是翻牌的錯才換大標。
              onUpgrade: () => context.push(
                '/paywall',
                extra: switch (state) {
                  _ when state.trialBlock == PracticeTrialBlock.daily =>
                    PaywallEntry.practiceTrialDailyUsed,
                  _ when state.trialBlock == PracticeTrialBlock.total =>
                    PaywallEntry.practiceTrialTotalUsed,
                  _
                      when state.upgradeRequired &&
                          state.continueUpgradeRequired =>
                    PaywallEntry.practiceContinue,
                  _
                      when (state.drawUpgradeRequired ||
                              state.drawQuotaExceeded) &&
                          !state.quotaExceeded &&
                          !state.upgradeRequired =>
                    PaywallEntry.practiceDraw,
                  _ => PaywallEntry.general,
                },
              ),
              onDismiss: () => ref
                  .read(practiceChatControllerProvider.notifier)
                  .clearError(),
            );
      final bottomBar = _BottomBar(
        state: state,
        inputController: _controller,
        inputFocusNode: _inputFocusNode,
        isDebriefing: state.isDebriefing,
        showStartCta: showOpeningProfile,
        setupStep: setupStep,
        repliesRevealing: _repliesRevealing,
        temperatureCue: cue == PracticeGuideCue.temperature
            ? barCue(PracticeGuideCue.temperature)
            : null,
        hintCue: cue == PracticeGuideCue.hint
            ? barCue(PracticeGuideCue.hint, target: _hintButtonKey)
            : null,
        hintButtonKey: _hintButtonKey,
        onStartChat: () => _startChatFromCta(state.sessionId),
        onOpenQuote: _openQuotePreview,
        onCancelQuote: () => ref
            .read(practiceChatControllerProvider.notifier)
            .cancelPendingQuote(),
        onSend: _send,
        onEndPractice: _endPractice,
        onRequestHint: () => _requestHint(),
        onHintApplied: (reply) {
          final current = ref.read(practiceChatControllerProvider);
          _appliedHintDraft = _BoundAppliedHintDraft(
            reply: reply,
            sessionId: current.sessionId,
            aiReplyCount: current.aiReplyCount,
          );
        },
        onFinish: () async {
          // 收尾必須等持久化成功才離開；失敗時留在畫面，否則這局
          // 下次會被練習室無限接回（R1 主審 P1：不得靜默漏標記）。
          final closed = await ref
              .read(practiceChatControllerProvider.notifier)
              .closeCurrentSession();
          if (!context.mounted) return;
          if (closed) {
            context.pop();
            return;
          }
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('收尾沒有存檔成功，請再按一次「完成」。'),
            ),
          );
        },
        onContinueSamePartner: _continueSamePartner,
        // 換人＝回圖鑑翻牌（top-level route，go 收斂 stack）。
        onNewPartner: () => context.go('/practice-collection'),
        onRestart: _restartSamePartner,
      );
      content = BrandScaffold(
        title: 'AI 實戰練習室',
        actions: [
          IconButton(
            icon: const Icon(Icons.history),
            tooltip: '最近練習',
            onPressed: () => _openHistory(context),
          ),
        ],
        resizeToAvoidBottomInset: true,
        // iPhone 鍵盤沒有收起鍵：點輸入框以外任何空白處都要能退出輸入狀態，
        // 否則開場前的資訊卡被鍵盤壓縮後使用者會卡在打字模式。
        body: GestureDetector(
          behavior: HitTestBehavior.translucent,
          onTap: () => _inputFocusNode.unfocus(),
          // 內容都在外面先建好：鍵盤升降時這裡每一格都會重排，不重建整串對話。
          child: LayoutBuilder(
            builder: (context, body) {
              if (_cues.current != null) {
                WidgetsBinding.instance.addPostFrameCallback((_) {
                  _checkCue();
                  _keepLastReplyInView();
                });
              }
              return Column(
                children: [
                  ...main,
                  if (errorBanner != null) errorBanner,
                  // 底部列裡有提醒（第 17、18 幕）時給一個上限，它才知道還剩多少高度可以用。
                  ConstrainedBox(
                    constraints: BoxConstraints(
                      maxHeight:
                          _cueAboutLastReply ? body.maxHeight : double.infinity,
                    ),
                    child: bottomBar,
                  ),
                ],
              );
            },
          ),
        ),
      );
    }

    // 翻牌揭曉儀式 overlay 已搬到角色圖鑑頁（翻牌入口所在地）；本頁不再掛載。
    return content;
  }

  /// 資料卡首屏：難度與模式（深色 scaffold 底，沿用原樣式；換一位入口已收斂角色圖鑑）、她的資料；首局再疊上
  /// Sydney 的兩步引導（[step]）。
  List<Widget> _buildOpening(
    PracticeChatState state,
    PracticeGuideStep? step, {
    required String? trialLine,
  }) {
    final parts = [
      _GuideDim(
        dimmed: step == PracticeGuideStep.start,
        child: _PracticeOpeningControls(
          state: state,
          onGameInfoTap: _openGameIntroSheet,
        ),
      ),
      Expanded(
        child: PracticeSetupStage(
          photo: _GuideDim(
            dimmed: step != null,
            spoken: step == null,
            child: _PracticeChatWorkspaceFrame(
              opening: true,
              child: _PracticeProfileHero(
                state: state,
                trialLine: trialLine,
                guided: step != null,
              ),
            ),
          ),
          // 引導時溫度計從底部列搬到這裡：氣泡太高時才蓋得到它。
          meter: step == null
              ? null
              : _GuideDim(
                  dimmed: true,
                  spoken: false,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                    child: _TemperatureMeter(state: state),
                  ),
                ),
          guide: step == null
              ? null
              : PracticeSetupGuide(
                  step: step,
                  girlName: state.girl!.displayName,
                  onNext: _onGuideNext,
                ),
        ),
      ),
    ];
    // 首局：畫面太矮（橫放）時縮的是上面這一塊，開聊鈕一定按得到。其他時候照原本的排法。
    return state.firstSetupLocked == true
        ? [Expanded(child: Column(children: parts))]
        : parts;
  }

  /// 開聊後：compact identity header（小圓照片＋名字/職業/難度）與對話；第一次進來時中間多一塊指著大頭貼的
  /// 提醒（第 16 幕），放不下就縮成對象列裡的一句。
  ///
  /// 對象列直接排在頁面上：畫面太矮放不下時，擠出去的跟沒有引導時一樣是最下面，它不會被蓋住。
  List<Widget> _buildChat(PracticeChatState state, PracticeGuideCue? cue) {
    final girlName = state.girl!.displayName;
    final avatarCue = cue == PracticeGuideCue.avatar;
    void shown() => _onCueShown(PracticeGuideCue.avatar, girlName);
    final transcript = Expanded(
      child: _PracticeChatWorkspaceFrame(child: _buildTranscript(state)),
    );
    return [
      _PracticeProfileBar(
        state: state,
        onOpenProfile: _hideShownCue,
        highlighted: avatarCue,
        cue: avatarCue && !_avatarCueAsBlock
            ? PracticeGuideAvatarCueInline(
                girlName: girlName,
                onDismiss: _cues.dismiss,
                onShown: shown,
              )
            : null,
      ),
      Expanded(
        child: LayoutBuilder(
          builder: (context, area) {
            if (cue == null) _chatRoom = area.maxHeight;
            if (!avatarCue) return Column(children: [transcript]);
            const avatarCenter = _PracticeProfileBar.avatarSize / 2;
            final cueRoom = area.maxHeight - _kChatRoomBelowAvatarCue;
            final asBlock = PracticeGuideCueBlock.fitsWithFigure(
              context,
              cue: PracticeGuideCue.avatar,
              girlName: girlName,
              width: area.maxWidth - kPracticeGuideEdge * 2,
              // 縮成一句時對象列會矮一點：多出一些高度才換回整塊，不會一直換來換去。
              maxHeight: _avatarCueAsBlock ? cueRoom : cueRoom - 16,
              targetX: avatarCenter,
            );
            if (asBlock != _avatarCueAsBlock) {
              // 對象列在這一格已經排好了，下一格才換。
              WidgetsBinding.instance.addPostFrameCallback((_) {
                if (mounted) setState(() => _avatarCueAsBlock = asBlock);
              });
            }
            return Column(
              children: [
                if (asBlock && _avatarCueAsBlock)
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: kPracticeGuideEdge,
                    ),
                    child: PracticeGuideCueBlock(
                      cue: PracticeGuideCue.avatar,
                      girlName: girlName,
                      maxHeight: cueRoom,
                      targetX: avatarCenter,
                      onDismiss: _cues.dismiss,
                      onShown: shown,
                    ),
                  ),
                transcript,
              ],
            );
          },
        ),
      ),
    ];
  }

  /// 對話那一欄：訊息、引用卡、她正在輸入，最後是拆解卡。
  Widget _buildTranscript(PracticeChatState state) {
    return ListView(
      controller: _scrollController,
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 18),
      children: [
        // 空白對話框的場景說明：送出第一則後整塊消失，
        // 對話框回到純訊息流。
        if (state.messages.isEmpty) _PracticeChatOriginIntro(state: state),
        // Game 局固定頂部教練泡泡：UI-only，不進
        // state.messages／API payload／Hive。
        if (state.learningMode == PracticeLearningMode.game)
          const PracticeGameCoachIntro(),
        for (var i = 0; i < state.messages.length; i++)
          if (_isReadReceipt(state.messages[i]))
            // 上一則是玩家泡泡時已讀疊在它的時間上方（LINE 排法），這裡不畫。
            if (i == 0 || !state.messages[i - 1].isFromMe)
              const _ReadReceipt()
            else
              const SizedBox.shrink()
          else if (_isBlockedLine(state.messages[i]))
            const _BlockedLine()
          else ...[
            // 回貼文的那則：引用卡畫在它上方（9.2 第 6 點）。
            if (state.quoteCards[i] case final card?)
              PracticeChatQuoteCard(
                key: ValueKey('practice-quote-card-$i'),
                quote: card,
                girl: state.girl,
                onOpen: () => _openQuotePreview(card),
              ),
            _Bubble(
              message: state.messages[i],
              girl: state.girl,
              readReceipt: _playerBubbleRead(
                state.messages,
                i,
                typing: state.isSending,
              ),
              stagger: i == state.messages.length - 1,
              repliesRevealing: _repliesRevealing,
              // 上面隔著引用卡就不貼緊上一則。
              grouped: i > 0 &&
                  !state.quoteCards.containsKey(i) &&
                  state.messages[i - 1].isFromMe == state.messages[i].isFromMe,
            ),
          ],
        if (state.isSending) _ThinkingBubble(girl: state.girl),
        if (state.debrief != null) ...[
          const SizedBox(height: 8),
          PracticeDebriefCard(
            summary: state.debrief!.summary,
            strengths: state.debrief!.strengths,
            watchouts: state.debrief!.watchouts,
            suggestedLine: state.debrief!.suggestedLine,
            vibe: state.debrief!.vibe,
            dateChance: state.debrief!.dateChance,
            dateChanceReason: state.debrief!.dateChanceReason,
            nextInviteMove: state.debrief!.nextInviteMove,
            gameBreakdownPhaseReached:
                state.debrief!.gameBreakdown?.phaseReached,
            gameBreakdownMissedVariable:
                state.debrief!.gameBreakdown?.missedVariable,
            gameBreakdownFailureState:
                state.debrief!.gameBreakdown?.failureState,
            gameBreakdownNextFirstLine:
                state.debrief!.gameBreakdown?.nextFirstLine,
            gameBreakdownInviteDirection:
                state.debrief!.gameBreakdown?.inviteDirection,
          ),
        ],
        if (state.hasRetiredDebrief) ...[
          const SizedBox(height: 8),
          const _RetiredDebriefNotice(),
        ],
      ],
    );
  }

  void _openHistory(BuildContext context) {
    // 清單與回顧頁跟著打開這一刻的練習室資料關卡走（#176 主審第 1 輪 P1-3）：之後換了帳號或開始整理，
    // 它們自己關掉，不留上一個帳號的逐字稿。
    final openedUnder = ref.read(practiceDataGateProvider).access;
    if (!openedUnder.isReady) return;
    final sessions = ref.read(recentPracticeSessionsProvider);
    showAppSheet<void>(
      context: context,
      backgroundColor: AppColors.brandInk,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (_) => PracticeDataBoundRoute(
        generation: openedUnder.generation,
        child: _RecentSessionsSheet(
          sessions: sessions,
          dataGeneration: openedUnder.generation,
          onResume: (sessionId) {
            if (!mounted) return;
            // 「最近練習」是一般入口（規格 9.2）：沒送出的引用就丟（點的是現在這場也一樣），
            // 之後的同意與教學時機照一般進來的（#173 主審第 1 輪 P2）。
            if (_fromCircleQuote) setState(() => _fromCircleQuote = false);
            // 只交場次 id：現在的聊天控制器從自己的資料重新讀，讀不到（清掉了、換了帳號）就不接
            // （#176 主審第 1 輪 P1-3）。
            ref
                .read(practiceChatControllerProvider.notifier)
                .resumeSessionFromHistory(sessionId);
          },
          onDelete: (session) async {
            // 刪整段對話（含同一位的所有續玩輪次），不能只刪最新一輪讓舊輪浮回。走現在的聊天控制器：
            // 它過期了（換了帳號）就不刪。
            await ref
                .read(practiceChatControllerProvider.notifier)
                .deleteVisibleThread(
                  PracticeSessionRepository.threadKeyOf(session),
                );
            ref.invalidate(recentPracticeSessionsProvider);
          },
        ),
      ),
    );
  }
}

// ── 未翻牌入口：每日翻牌 CTA（Batch 3 最小可用層；卡背/3D/光圈 等視覺留 Batch 4）──
class _PracticeLockedEntry extends ConsumerWidget {
  const _PracticeLockedEntry({required this.state});

  final PracticeChatState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final upgradeLocked = state.drawUpgradeRequired;
    final quotaLocked = state.drawQuotaExceeded;
    final subscription = ref.watch(subscriptionProvider);
    // 批 3：free 每日免費抽已移除，「每日」字樣只對付費 tier 為真。
    final isPremium = subscription.isPremium;
    return Center(
      child: SingleChildScrollView(
        key: const ValueKey('practice-locked-entry'),
        padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              Icons.auto_awesome,
              size: 52,
              color: AppColors.ctaStart,
            ),
            const SizedBox(height: 24),
            Text(
              isPremium ? '每日登入解鎖新女孩' : '翻牌解鎖新女孩',
              textAlign: TextAlign.center,
              style: AppTypography.titleLarge.copyWith(
                color: AppColors.onBackgroundPrimary,
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 8),
            Text(
              '到角色圖鑑翻開今日對象，開始練習。',
              style: AppTypography.bodyMedium.copyWith(
                color: AppColors.onBackgroundSecondary,
                height: 1.5,
              ),
            ),
            const SizedBox(height: 32),
            if (upgradeLocked || quotaLocked)
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  key: const ValueKey('practice-draw-upgrade-primary'),
                  onPressed: AppHaptics.onPress(
                    () => context.push(
                      '/paywall',
                      extra: PaywallEntry.practiceDraw,
                    ),
                  ),
                  style: FilledButton.styleFrom(
                    backgroundColor: AppColors.ctaStart,
                    foregroundColor: AppColors.onCta,
                    padding: const EdgeInsets.symmetric(vertical: 16),
                  ),
                  child: Text(upgradeLocked ? '升級解鎖更多女孩' : '查看方案'),
                ),
              )
            else
              // Task 5：翻牌觸發點全收斂角色圖鑑，這裡只做導引。
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  key: const ValueKey('practice-goto-collection-cta'),
                  onPressed: AppHaptics.onPress(
                      () => context.push('/practice-collection')),
                  style: FilledButton.styleFrom(
                    backgroundColor: AppColors.ctaStart,
                    foregroundColor: AppColors.onCta,
                    padding: const EdgeInsets.symmetric(vertical: 16),
                  ),
                  child: const Text('去圖鑑翻牌'),
                ),
              ),
            if (state.drawUpgradeRequired) ...[
              const SizedBox(height: 16),
              Text(
                state.errorMessage ?? '升級後每天可以翻更多陪練女孩。',
                textAlign: TextAlign.center,
                style: AppTypography.caption.copyWith(
                  color: AppColors.onBackgroundSecondary,
                ),
              ),
              const SizedBox(height: 8),
              OutlinedButton(
                key: const ValueKey('practice-draw-upgrade'),
                onPressed: () => context.push(
                  '/paywall',
                  extra: PaywallEntry.practiceDraw,
                ),
                child: const Text('升級解鎖'),
              ),
            ] else if (state.drawQuotaExceeded) ...[
              const SizedBox(height: 16),
              Text(
                // 翻牌窗以台北中午 12 點為界（server draw_decision.ts）；
                // 「明天中午」在中午前用完的情境是錯的，講週期不講日期。
                state.errorMessage ??
                    practiceDrawUsedUpMessage(subscription.tier),
                key: const ValueKey('practice-draw-quota'),
                textAlign: TextAlign.center,
                style: AppTypography.caption.copyWith(
                  color: AppColors.error,
                ),
              ),
            ] else if (state.errorMessage != null) ...[
              const SizedBox(height: 16),
              Text(
                state.errorMessage!,
                textAlign: TextAlign.center,
                style: AppTypography.caption.copyWith(
                  color: AppColors.error,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

// ── 首局引導：調暗、鎖住的設定、底部列裡的提醒 ───────────────────────────

/// 第 17、18 幕排進頁面時留給對話的高度：他那句、她的回覆與溫度計同時看得到。
const double _kChatRoomBesideCue = 132;

/// 第 16 幕時還沒有訊息，看得到底下是對話就好。
const double _kChatRoomBelowAvatarCue = 56;

/// 再擠也留給對話的高度：她最後那則回覆看得到一行（62＝外框、清單下緣與泡泡的留白）。
double _lastReplyRoomOf(BuildContext context) =>
    MediaQuery.textScalerOf(context).scale(AppTypography.bodyMedium.fontSize!) *
        1.4 +
    62;

/// 引導時不在講的那一區：調暗。[touchable]、[spoken] 是 false 時點不到、讀屏也不念。
class _GuideDim extends StatelessWidget {
  const _GuideDim({
    required this.dimmed,
    this.touchable = true,
    this.spoken = true,
    required this.child,
  });

  static const double opacity = 0.42;

  final bool dimmed;
  final bool touchable;
  final bool spoken;
  final Widget child;

  @override
  Widget build(BuildContext context) => IgnorePointer(
        ignoring: !touchable,
        child: ExcludeSemantics(
          excluding: !spoken,
          child: AnimatedOpacity(
            opacity: dimmed ? opacity : 1,
            duration: MediaQuery.disableAnimationsOf(context)
                ? Duration.zero
                : AppMotion.state,
            curve: AppMotion.easeOut,
            child: child,
          ),
        ),
      );
}

/// 首局鎖住的一排設定：讀屏只念一句「現在是什麼、不能改」，不逐顆念按不動的選項。
class _LockedSetupRow extends StatelessWidget {
  const _LockedSetupRow({
    required this.locked,
    required this.order,
    required this.label,
    required this.child,
  });

  final bool locked;
  final double order;
  final String label;
  final Widget child;

  @override
  Widget build(BuildContext context) => locked
      ? Semantics(
          container: true,
          sortKey: OrdinalSortKey(order),
          label: '$label，已選取，已鎖定',
          child: ExcludeSemantics(child: child),
        )
      : child;
}

/// 第 17、18 幕排在底部列裡：底部列自己排完剩下的高度，先留給角色列與對話，再給提醒；連一句話都放不下就先
/// 不畫。
class _BarCue extends StatelessWidget {
  const _BarCue({
    required this.cue,
    required this.girlName,
    required this.target,
    required this.onDismiss,
    required this.onShown,
  });

  /// 對話與提醒加起來至少要多高，才放得下一句話。
  static double minRoomOf(BuildContext context) =>
      _lastReplyRoomOf(context) + PracticeGuideCueBlock.shortHeight;

  final PracticeGuideCue cue;
  final String girlName;

  /// 尖角要指著的那顆鈕；null＝整條都在下面，指中間就好。
  final GlobalKey? target;
  final VoidCallback onDismiss;
  final VoidCallback onShown;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
        builder: (context, spare) {
          final room = spare.maxHeight - _PracticeProfileBar.heightOf(context);
          if (room < minRoomOf(context)) return const SizedBox.shrink();
          Widget block(double? targetX) => PracticeGuideCueBlock(
                cue: cue,
                girlName: girlName,
                maxHeight: room - _kChatRoomBesideCue,
                tightHeight: room - _lastReplyRoomOf(context),
                targetX: targetX,
                onDismiss: onDismiss,
                onShown: onShown,
              );
          return switch (target) {
            final target? => PracticeGuideTargetX(
                target: target,
                fallback: (width) => width - 60,
                builder: (_, x) => block(x),
              ),
            null => block(null),
          };
        },
      );
}

// ── 開場前控制列：難度 chips（深色 scaffold 底，沿用原樣式）──
// 換一位入口已收斂角色圖鑑（Task 5）：這裡只留難度與教學模式控制。
class _PracticeOpeningControls extends ConsumerWidget {
  const _PracticeOpeningControls({
    required this.state,
    required this.onGameInfoTap,
  });

  final PracticeChatState state;
  final VoidCallback onGameInfoTap;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _DifficultyChips(state: state),
          const SizedBox(height: 8),
          _LearningModeToggle(
            state: state,
            onChanged: (mode) => ref
                .read(practiceChatControllerProvider.notifier)
                .setPracticeLearningMode(mode),
            onGameInfoTap: onGameInfoTap,
          ),
        ],
      ),
    );
  }
}

/// 首局的兩排設定為什麼改不了。
class _FirstSetupLockLine extends StatelessWidget {
  const _FirstSetupLockLine();

  @override
  Widget build(BuildContext context) => Semantics(
        container: true,
        sortKey: const OrdinalSortKey(PracticeSetupGuide.lockOrder),
        child: Padding(
          key: const ValueKey('practice-first-setup-lock'),
          padding: const EdgeInsets.all(4),
          child: Row(
            children: [
              const Icon(
                TablerIcons.lock,
                size: 15,
                color: AppColors.ctaStart,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  '第一局固定，第二局起可調整',
                  style: AppTypography.caption.copyWith(
                    color: AppColors.onBackgroundPrimary,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            ],
          ),
        ),
      );
}

// ── 聊天中對象列：compact identity header（小圓照片＋名字/職業/難度），點開 profile sheet ──
class _PracticeProfileBar extends StatelessWidget {
  const _PracticeProfileBar({
    required this.state,
    required this.onOpenProfile,
    this.highlighted = false,
    this.cue,
  });

  static const double avatarSize = 40;

  /// 這一列大概多高（大字時是兩行字撐開的）。只用來分配提醒能用多少高度。
  static double heightOf(BuildContext context) {
    final line = MediaQuery.textScalerOf(context)
            .scale(AppTypography.caption.fontSize!) *
        1.4;
    return 12 + math.max(avatarSize, line * 2 + 2);
  }

  final PracticeChatState state;

  /// 點開簡介之前先做的事（收起提醒）。
  final VoidCallback onOpenProfile;

  /// 第 16 幕：圈住大頭貼。
  final bool highlighted;

  /// 第 16 幕放不下整塊提醒時，借名字這一格放一句。
  final Widget? cue;

  @override
  Widget build(BuildContext context) {
    final girl = state.girl!;
    final cue = this.cue;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: () {
          onOpenProfile();
          showPracticeProfileSheet(
            context,
            girl,
            threadId: practiceThreadIdFor(
              sessionId: state.sessionId,
              visiblePracticeThreadId: state.visiblePracticeThreadId,
            ),
          );
        },
        child: Padding(
          padding: EdgeInsets.symmetric(vertical: cue == null ? 2 : 0),
          child: Row(
            children: [
              PracticeGuideRing(
                visible: highlighted,
                radius: 999,
                inset: const EdgeInsets.all(4),
                child: PracticeGirlPhoto(
                  key: const ValueKey('practice-profile-avatar'),
                  profile: girl,
                  width: avatarSize,
                  height: avatarSize,
                  circle: true,
                  cacheWidth: practiceGirlPhotoCacheWidth(
                    context,
                    width: avatarSize,
                    height: avatarSize,
                  ),
                ),
              ),
              if (cue != null) ...[
                const SizedBox(width: 16),
                Expanded(child: cue),
              ] else ...[
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '${girl.displayName} · ${girl.professionLabel}',
                        style: AppTypography.caption.copyWith(
                          color: AppColors.onBackgroundSecondary,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        '${girl.age} · ${girl.city} · ${state.difficultyLabel}',
                        style: AppTypography.caption.copyWith(
                          color: AppColors.onBackgroundSecondary
                              .withValues(alpha: 0.8),
                        ),
                      ),
                    ],
                  ),
                ),
                Icon(
                  Icons.expand_more,
                  size: 18,
                  color: AppColors.onBackgroundSecondary.withValues(alpha: 0.7),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _DifficultyChips extends ConsumerWidget {
  const _DifficultyChips({required this.state});

  final PracticeChatState state;

  static const _options = <(PracticeDifficultyPreference, String, String)>[
    (PracticeDifficultyPreference.easy, '輕鬆', '她今天心情不錯，願意給你空間'),
    (PracticeDifficultyPreference.normal, '一般', '真實體感，會已讀、會變短'),
    (PracticeDifficultyPreference.challenge, '挑戰', '高標準對象，不救場、會句點你'),
    (PracticeDifficultyPreference.random, '隨機', '每場隨機抽一檔難度'),
  ];

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // 防禦性 orElse：enum 之後加值若忘了同步 _options，chip 只是少畫一顆
    // （靜默），這裡絕不能讓 firstWhere 丟 StateError 崩整頁 → 退回最後一筆。
    final (_, selectedLabel, subtitle) = _options.firstWhere(
      (option) => option.$1 == state.difficultyPreference,
      orElse: () => _options.last,
    );
    final locked = state.firstSetupLocked == true;
    return _LockedSetupRow(
      locked: locked,
      order: PracticeSetupGuide.difficultyOrder,
      label: '難度：$selectedLabel',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // 夥伴稿：四檔難度是一條連體 segmented bar，不是四顆各自帶框的 pill。
          Container(
            padding: const EdgeInsets.all(3),
            decoration: BoxDecoration(
              color: AppColors.brandInk.withValues(alpha: 0.58),
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
            ),
            child: Row(
              children: [
                for (final (pref, label, _) in _options)
                  Expanded(
                    child: _DifficultyChip(
                      key: ValueKey('practice-difficulty-${pref.name}'),
                      label: label,
                      selected: state.difficultyPreference == pref,
                      onTap: locked
                          ? null
                          : () {
                              // 只在真的切檔時震；重複點已選中那格不震。
                              if (state.difficultyPreference != pref) {
                                AppHaptics.light();
                              }
                              ref
                                  .read(practiceChatControllerProvider.notifier)
                                  .setDifficultyPreference(pref);
                            },
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 6),
          Text(
            subtitle,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary.withValues(alpha: 0.8),
            ),
          ),
        ],
      ),
    );
  }
}

class _DifficultyChip extends StatelessWidget {
  const _DifficultyChip({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;

  /// null＝首局鎖住：選中的照樣亮著，其他的淡掉。
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: AnimatedContainer(
        duration: AppMotion.state,
        curve: AppMotion.easeOut,
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 9),
        decoration: BoxDecoration(
          color: selected
              ? AppColors.ctaStart.withValues(alpha: 0.16)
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
                ? AppColors.ctaStart
                : AppColors.onBackgroundSecondary
                    .withValues(alpha: onTap == null ? 0.42 : 1),
            fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
          ),
        ),
      ),
    );
  }
}

// ── 淺色聊天工作區：沿用 analyze-chat 的對話視窗底色 ─────────────────────
class _LearningModeToggle extends StatelessWidget {
  const _LearningModeToggle({
    required this.state,
    required this.onChanged,
    required this.onGameInfoTap,
  });

  final PracticeChatState state;
  final ValueChanged<PracticeLearningMode> onChanged;

  /// 開 Game 教學卡：Game 選中時 info icon 重看；非 SR 點鎖定分頁也走這
  /// （2026-08-08 拍板：不分 N/R/SR 都要認識玩法，取代原本只閃鎖定字幕）。
  final VoidCallback onGameInfoTap;

  @override
  Widget build(BuildContext context) {
    final gameAvailable = state.canUseGameMode;
    final gameLockedByRarity = state.canChangeLearningMode && !gameAvailable;
    final descriptors = [
      const _LearningModeDescriptor(
        mode: PracticeLearningMode.standard,
        icon: Icons.chat_bubble_outline,
        title: '標準',
        badge: '真人感',
        summary: '她照真實反應，沒有教學鷹架',
        accent: Color(0xFFBCA7FF),
      ),
      const _LearningModeDescriptor(
        mode: PracticeLearningMode.beginner,
        icon: Icons.school_outlined,
        title: '新手',
        badge: '有提示',
        summary: 'AI 給提示，看著溫度計升溫',
        accent: AppColors.info,
      ),
      _LearningModeDescriptor(
        mode: PracticeLearningMode.game,
        icon: Icons.sports_esports_outlined,
        title: 'Game',
        badge: gameAvailable ? 'SR速約' : 'SR解鎖',
        summary: gameAvailable ? '她會考你、會給診斷，目標是速約' : '抽到 SR 角色卡解鎖 Game',
        accent: AppColors.ctaStart,
      ),
    ];
    final selectedDescriptor = descriptors.firstWhere(
      (descriptor) => descriptor.mode == state.learningMode,
    );
    final locked = state.firstSetupLocked == true;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _LockedSetupRow(
          locked: locked,
          order: PracticeSetupGuide.modeOrder,
          label: '模式：${selectedDescriptor.title}',
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: AppColors.brandSurface2.withValues(alpha: 0.42),
              borderRadius: BorderRadius.circular(18),
              border: Border.all(
                color: AppColors.onBackgroundSecondary.withValues(alpha: 0.18),
              ),
            ),
            child: Padding(
              padding: const EdgeInsets.all(4),
              child: Row(
                children: descriptors.map((descriptor) {
                  final enabled = descriptor.mode == PracticeLearningMode.game
                      ? state.canChangeLearningMode && gameAvailable
                      : state.canChangeLearningMode;
                  return Expanded(
                    child: _LearningModeSegment(
                      key: ValueKey(
                        'practice-learning-mode-${descriptor.mode.name}',
                      ),
                      descriptor: descriptor,
                      selected: state.learningMode == descriptor.mode,
                      enabled: enabled,
                      locked: locked,
                      onTap: () {
                        // 只在真的切模式時震；重複點已選中那格不震。
                        if (state.learningMode != descriptor.mode) {
                          AppHaptics.light();
                        }
                        onChanged(descriptor.mode);
                      },
                      // 鎖定的 Game 分頁點了開教學卡（不切模式），讓非 SR
                      // 用戶也認識玩法；解鎖條件在卡內講清楚。
                      onDisabledTap:
                          descriptor.mode == PracticeLearningMode.game &&
                                  gameLockedByRarity
                              ? AppHaptics.onPress(onGameInfoTap)
                              : null,
                    ),
                  );
                }).toList(),
              ),
            ),
          ),
        ),
        const SizedBox(height: 8),
        // 首局：這一行改成說明為什麼改不了（模式在做什麼由 Sydney 講）。
        if (locked)
          const _FirstSetupLockLine()
        else
          Padding(
            key: ValueKey(
              'practice-learning-mode-subtitle-${selectedDescriptor.mode.name}',
            ),
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
            child: Row(
              children: [
                Icon(
                  selectedDescriptor.icon,
                  size: 15,
                  color: AppColors.onBackgroundSecondary,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    '${selectedDescriptor.title}｜${selectedDescriptor.summary}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                // Game 選中（必然已解鎖）才有教學卡可重看的 info icon。
                if (selectedDescriptor.mode == PracticeLearningMode.game)
                  GestureDetector(
                    key: const ValueKey('practice-game-intro-info'),
                    onTap: AppHaptics.onPress(onGameInfoTap),
                    behavior: HitTestBehavior.opaque,
                    child: Padding(
                      padding: const EdgeInsets.only(left: 8),
                      child: Icon(
                        Icons.info_outline,
                        size: 16,
                        color: selectedDescriptor.accent,
                      ),
                    ),
                  ),
              ],
            ),
          ),
      ],
    );
  }
}

class _LearningModeDescriptor {
  const _LearningModeDescriptor({
    required this.mode,
    required this.icon,
    required this.title,
    required this.badge,
    required this.summary,
    required this.accent,
  });

  final PracticeLearningMode mode;
  final IconData icon;
  final String title;
  final String badge;
  final String summary;
  final Color accent;
}

class _LearningModeSegment extends StatelessWidget {
  const _LearningModeSegment({
    super.key,
    required this.descriptor,
    required this.selected,
    required this.enabled,
    required this.locked,
    required this.onTap,
    this.onDisabledTap,
  });

  final _LearningModeDescriptor descriptor;
  final bool selected;
  final bool enabled;

  /// 首局鎖住：按不動，但選中的那一格照樣亮著，看得出現在是什麼。
  final bool locked;
  final VoidCallback onTap;
  final VoidCallback? onDisabledTap;

  @override
  Widget build(BuildContext context) {
    final accent = descriptor.accent;
    final bright = enabled || (locked && selected);
    final foreground = bright
        ? selected
            ? AppColors.ctaStart
            : AppColors.onBackgroundSecondary.withValues(alpha: 0.88)
        : AppColors.onBackgroundSecondary.withValues(alpha: 0.42);
    final badgeColor = bright
        ? selected
            ? AppColors.onBackgroundSecondary
            : accent
        : AppColors.onBackgroundSecondary.withValues(alpha: 0.45);
    return Tooltip(
      message: descriptor.summary,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 2),
        child: Material(
          color: Colors.transparent,
          borderRadius: BorderRadius.circular(18),
          child: InkWell(
            borderRadius: BorderRadius.circular(18),
            onTap: enabled ? onTap : onDisabledTap,
            child: AnimatedContainer(
              duration: AppMotion.state,
              curve: AppMotion.easeOut,
              // 首局的大字要放得下兩行；其他時候是原本的固定高度。
              constraints: BoxConstraints(
                minHeight: 58,
                maxHeight: locked ? 200 : 58,
              ),
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
              // 選中態沿用正上方難度 chip 的同一套處方（橘底＋橘框）。原本靠
              // 同一個紫色的不透明度差（0.92 vs 軌道 0.42）表達，深色底上看不出來。
              decoration: BoxDecoration(
                color: selected
                    ? AppColors.ctaStart.withValues(alpha: 0.16)
                    : Colors.transparent,
                borderRadius: BorderRadius.circular(18),
                border: Border.all(
                  color: selected
                      ? AppColors.ctaStart.withValues(alpha: 0.45)
                      : Colors.transparent,
                ),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(descriptor.icon, size: 15, color: foreground),
                      const SizedBox(width: 4),
                      Flexible(
                        child: Text(
                          descriptor.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.caption.copyWith(
                            color: foreground,
                            fontWeight: FontWeight.w900,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 3),
                  Text(
                    descriptor.badge,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                    style: AppTypography.caption.copyWith(
                      color: badgeColor,
                      fontSize: 12,
                      fontWeight: FontWeight.w800,
                      height: 1,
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

class _PracticeChatWorkspaceFrame extends StatelessWidget {
  const _PracticeChatWorkspaceFrame({
    required this.child,
    this.opening = false,
  });

  final Widget child;
  final bool opening;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth > 600 ? 600.0 : constraints.maxWidth;
        final frame = Padding(
          padding: opening
              ? const EdgeInsets.fromLTRB(16, 8, 16, 8)
              : const EdgeInsets.fromLTRB(16, 12, 16, 8),
          child: _PracticeChatWorkspace(opening: opening, child: child),
        );

        return Center(
          child: constraints.hasBoundedHeight
              ? SizedBox(
                  width: width,
                  height: constraints.maxHeight,
                  child: frame,
                )
              : SizedBox(width: width, child: frame),
        );
      },
    );
  }
}

class _PracticeChatWorkspace extends StatelessWidget {
  const _PracticeChatWorkspace({
    required this.child,
    this.opening = false,
  });

  static const _radius = BorderRadius.all(Radius.circular(18));

  final Widget child;
  final bool opening;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const ValueKey('practice-chat-workspace'),
      width: double.infinity,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: opening ? Colors.transparent : AppColors.transcriptBoard,
        borderRadius: opening ? BorderRadius.zero : _radius,
        boxShadow: opening
            ? null
            : [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.12),
                  blurRadius: 18,
                  offset: const Offset(0, 10),
                ),
              ],
      ),
      child: DefaultTextStyle.merge(
        style: TextStyle(
          color: opening
              ? AppColors.onBackgroundPrimary
              : AppColors.glassTextPrimary,
        ),
        child: child,
      ),
    );
  }
}

// ── 首屏 hero：以對象大照片 profile card 作為第一視覺，引導先發第一句 ──
class _PracticeProfileHero extends StatelessWidget {
  const _PracticeProfileHero({
    required this.state,
    this.trialLine,
    this.guided = false,
  });

  final PracticeChatState state;

  /// Sydney 的兩步引導正站在照片上：照片先不能點開放大，名字掛到照片左上角（下面那一行多半被擋住）。
  final bool guided;

  /// 從動態私訊進來、免費試玩在算場次：「會用掉 1 場（今天還剩 N 場）」。
  final String? trialLine;

  @override
  Widget build(BuildContext context) {
    final girl = state.girl!;
    // 難度已由下方控制列的 chips 呈現，這裡只放人格／興趣／生活風格，避免重複。
    final tags = <String>[
      if (state.personaLabel.isNotEmpty) state.personaLabel,
      ...girl.interestTags.take(2),
      ...girl.lifestyleTags.take(1),
    ];
    // 認識場合要在送出第一句話「之前」就看得到——它決定開場該用什麼語氣切入
    // （街頭搭訕跟 IG 冷私訊的破冰方式完全不同），事後才在 profile sheet 看到
    // 等於練習當下缺了關鍵資訊。算法與 practice_profile_sheet.dart 用同一顆
    // practiceAcquaintanceOriginFor，threadId 組法也一致，保證跟開聊後看到的
    // 是同一個管道。
    final origin = practiceAcquaintanceOriginFor(
      profileId: girl.profileId,
      professionId: girl.professionId,
      threadId: practiceThreadIdFor(
        sessionId: state.sessionId,
        visiblePracticeThreadId: state.visiblePracticeThreadId,
      ),
    );
    // 首屏底部是「開始和她聊」CTA、沒有輸入框，鍵盤不可能壓在這張卡上面，
    // 所以這裡不再需要拖動收鍵盤的保護。
    return SingleChildScrollView(
      key: const ValueKey('practice-profile-hero'),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(16, 24, 16, 24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          GestureDetector(
            key: const ValueKey('practice-profile-hero-photo'),
            onTap:
                guided ? null : () => showPracticeGirlFullPhoto(context, girl),
            child: Stack(
              children: [
                PracticeGirlPhoto(
                  profile: girl,
                  width: double.infinity,
                  height: 320,
                  borderRadius: BorderRadius.circular(22),
                  // 全寬：以螢幕寬當框寬的上限。
                  cacheWidth: practiceGirlPhotoCacheWidth(
                    context,
                    width: MediaQuery.sizeOf(context).width,
                    height: 320,
                  ),
                ),
                if (guided)
                  Positioned(
                    left: 10,
                    top: 10,
                    child: _HeroNamePill('${girl.displayName}，${girl.age}'),
                  )
                else
                  const Positioned(
                    right: 10,
                    bottom: 10,
                    child: PracticeGirlPhotoExpandHint(),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          Text(
            '${girl.displayName}，${girl.age}',
            style: AppTypography.titleLarge.copyWith(
              color: AppColors.onBackgroundPrimary,
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            '${girl.professionLabel} · ${girl.city}',
            style: AppTypography.bodyMedium.copyWith(
              color: AppColors.onBackgroundSecondary,
            ),
          ),
          const SizedBox(height: 8),
          // 夥伴稿：人格／興趣是一行點分隔文字，只有人格標籤用橘色，
          // 不再是四顆橘框 chip 跟照片搶視覺。
          Text.rich(
            TextSpan(
              children: [
                for (var i = 0; i < tags.length; i++) ...[
                  if (i > 0)
                    TextSpan(
                      text: '  ·  ',
                      style: TextStyle(
                        color: AppColors.onBackgroundSecondary.withValues(
                          alpha: 0.5,
                        ),
                      ),
                    ),
                  TextSpan(
                    text: tags[i],
                    style: TextStyle(
                      color: i == 0
                          ? AppColors.ctaStart
                          : AppColors.onBackgroundSecondary,
                    ),
                  ),
                ],
              ],
            ),
            style: AppTypography.bodyMedium.copyWith(height: 1.5),
          ),
          const SizedBox(height: 16),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(
                Icons.route_outlined,
                size: 16,
                color: AppColors.onBackgroundSecondary.withValues(alpha: 0.75),
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  origin.sharedFact,
                  style: AppTypography.caption.copyWith(
                    color: AppColors.onBackgroundSecondary,
                    height: 1.4,
                  ),
                ),
              ),
            ],
          ),
          if (state.pendingQuote != null) ...[
            const SizedBox(height: 10),
            _HeroQuoteContext(
              startsNewSegment: state.quoteStartsNewSegment,
              trialLine: trialLine,
            ),
          ],
          const SizedBox(height: 16),
          Text(
            girl.selfIntro,
            style: AppTypography.bodyMedium.copyWith(
              color: AppColors.onBackgroundSecondary,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 18),
          Text(
            state.learningMode == PracticeLearningMode.game
                ? '這局是 Game：照五階段推進——開場、展示、測試、張力、收尾。\n'
                    '第 1 步「開場」：用「狀態＋感受」丟一顆有情緒的球，'
                    '留一半讓她想追問。別用「在幹嘛」查戶口開局。'
                : '對方是個有自己個性的陪練女孩，不是教練。\n傳第一句出去，看看她怎麼回，練你的真實反應。',
            key: const ValueKey('practice-hero-guidance'),
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 8),
          Text(
            '首次 AI 回覆成功才扣 1 則；進來或送出失敗不扣。\n扣完這 1 則，本場最多可聊 20 回合（你傳一次、她回一次），教練拆解不另扣。',
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary.withValues(alpha: 0.72),
              height: 1.45,
            ),
          ),
        ],
      ),
    );
  }
}

/// 引導時掛在照片左上角的名字。
class _HeroNamePill extends StatelessWidget {
  const _HeroNamePill(this.label);

  final String label;

  @override
  Widget build(BuildContext context) => DecoratedBox(
        decoration: BoxDecoration(
          color: AppColors.brandInk.withValues(alpha: 0.72),
          borderRadius: BorderRadius.circular(999),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          child: Text(
            label,
            style: AppTypography.titleSmall.copyWith(
              color: AppColors.onBackgroundPrimary,
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
      );
}

/// 接回的那場聊不了時，小視窗開頭說的原因：被她封鎖優先，再來是聊滿 20 回合，其他（例如已經
/// 按了結束練習）都說已經結束。
@visibleForTesting
String practiceQuoteEndedReason(PracticeChatState state) {
  if (state.partnerBlocked) return '上一場她已經封鎖你了。';
  if (state.sessionComplete && state.aiReplyCount >= kMaxPracticeAiReplies) {
    return '上一場已經聊滿 20 回合。';
  }
  return '上一場已經結束了。';
}

/// 從動態私訊進來、開新的一場：「會用掉 1 場（今天還剩 N 場）」。免費試玩沒在算、今天沒剩
/// （照理進不來，查不到時照舊放行）就不寫。查到的已經過了早上 8 點的恢復時間：今天剩幾場
/// 是舊的，只寫會用掉 1 場（#173 主審第 1 輪 P2）。
String? practiceQuoteTrialLine(PracticeFreeTrialStatus? trial,
    {DateTime? now}) {
  if (trial == null || !trial.enforced) return null;
  if (practiceFreeTrialTodayStale(trial, now: now)) {
    return trial.remaining > 0 ? '會用掉 1 場' : null;
  }
  final left = math.min(trial.remaining, trial.remainingToday);
  if (left <= 0) return null;
  return '會用掉 1 場（今天還剩 $left 場）';
}

/// 資料卡上的私訊引用說明（9.2 第 1 點）：他是從她的貼文過來的；上一段聊完的免費用戶開了
/// 新的一段時，先講她不記得上次；免費試玩在算場次時寫這場會用掉 1 場。
class _HeroQuoteContext extends StatelessWidget {
  const _HeroQuoteContext({
    required this.startsNewSegment,
    required this.trialLine,
  });

  final bool startsNewSegment;
  final String? trialLine;

  @override
  Widget build(BuildContext context) {
    final lines = [
      '你在動態看到她的貼文',
      if (startsNewSegment) '這是新的一段練習，她不記得上次',
      if (trialLine != null) trialLine!,
    ];
    return Row(
      key: const ValueKey('practice-hero-quote-context'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(
          Icons.send_rounded,
          size: 16,
          color: AppColors.ctaStart.withValues(alpha: 0.9),
        ),
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            lines.join('\n'),
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary,
              height: 1.5,
            ),
          ),
        ),
      ],
    );
  }
}

enum _QuoteEndedChoice { startFresh, debrief }

/// 接回的那場已經聊不了時的小視窗（9.2 第 1 點）：開新的一場回這則，或先看上一場的拆解。
class _QuoteEndedDialog extends StatelessWidget {
  const _QuoteEndedDialog({
    required this.reason,
    required this.freshLabel,
    required this.canDebrief,
  });

  final String reason;
  final String freshLabel;
  final bool canDebrief;

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      key: const ValueKey('practice-quote-ended-dialog'),
      backgroundColor: AppColors.brandSurface,
      title: Text(
        '要回她這則貼文嗎？',
        style: AppTypography.titleMedium.copyWith(
          color: AppColors.onBackgroundPrimary,
          fontWeight: FontWeight.w800,
        ),
      ),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            '$reason要回這則得開新的一場，她不會記得上一場。',
            style: AppTypography.bodyMedium.copyWith(
              color: AppColors.onBackgroundSecondary,
              height: 1.5,
            ),
          ),
          const SizedBox(height: 20),
          FilledButton(
            key: const ValueKey('practice-quote-ended-fresh'),
            onPressed: AppHaptics.onPress(
              () => Navigator.of(context).pop(_QuoteEndedChoice.startFresh),
            ),
            style: FilledButton.styleFrom(
              backgroundColor: AppColors.ctaStart,
              foregroundColor: AppColors.onCta,
              padding: const EdgeInsets.symmetric(vertical: 14),
            ),
            child: Text(freshLabel, textAlign: TextAlign.center),
          ),
          if (canDebrief) ...[
            const SizedBox(height: 8),
            TextButton(
              key: const ValueKey('practice-quote-ended-debrief'),
              onPressed: () =>
                  Navigator.of(context).pop(_QuoteEndedChoice.debrief),
              style: TextButton.styleFrom(
                foregroundColor: AppColors.onBackgroundSecondary,
              ),
              child: const Text('先看上一場的拆解'),
            ),
          ],
        ],
      ),
    );
  }
}

/// 空白對話框的開場說明：把「你們是怎麼認識的」直接寫在對話框裡。
///
/// 為什麼要在這裡再寫一次（資料卡上已經有一份）——按下「開始和她聊」之後資料卡
/// 就收起來了，而認識場合正是決定第一句語氣的那個資訊（街頭搭訕跟 IG 冷私訊
/// 的破冰方式完全不同）。送出第一則訊息後由呼叫端（messages.isEmpty）整塊撤掉，
/// 不留在歷史訊息裡佔位。
///
/// 算法與 _PracticeProfileHero／practice_profile_sheet.dart 共用同一顆
/// practiceAcquaintanceOriginFor，threadId 組法也一致，保證三個地方看到的是
/// 同一個管道。
class _PracticeChatOriginIntro extends StatelessWidget {
  const _PracticeChatOriginIntro({required this.state});

  final PracticeChatState state;

  @override
  Widget build(BuildContext context) {
    final girl = state.girl!;
    final origin = practiceAcquaintanceOriginFor(
      profileId: girl.profileId,
      professionId: girl.professionId,
      threadId: practiceThreadIdFor(
        sessionId: state.sessionId,
        visiblePracticeThreadId: state.visiblePracticeThreadId,
      ),
    );
    return Padding(
      key: const ValueKey('practice-chat-origin-intro'),
      padding: const EdgeInsets.fromLTRB(8, 8, 8, 16),
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            decoration: BoxDecoration(
              color: AppColors.ctaStart.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(999),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(
                  TablerIcons.route,
                  size: 14,
                  color: AppColors.ctaEnd,
                ),
                const SizedBox(width: 6),
                Text(
                  origin.label,
                  style: AppTypography.caption.copyWith(
                    color: AppColors.ctaEnd,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 10),
          Text(
            origin.sharedFact,
            textAlign: TextAlign.center,
            style: AppTypography.bodyMedium.copyWith(
              color: AppColors.glassTextSecondary,
              height: 1.5,
            ),
          ),
        ],
      ),
    );
  }
}

// ── 訊息泡泡 ──────────────────────────────────────────────────────────
// 共用分析片段的泡泡外觀：我方蜜桃色靠右、對方白色靠左；分則、時間與動畫留在練習室。
//
// 分則顯示（2026-08-11）：真人傳 LINE 是一次連發 2-3 則短訊，不是一段長句。
// server 端的 NPC 回覆與 Hint 可貼句都改成用換行分則，這裡照換行拆成多顆泡。
//
// 鐵律：**多顆泡仍然是一則訊息、一個 turn、一次請求、扣一次額度**。
// 本地不會存成多筆 PracticeMessage——那會讓本地索引和 request.turns 索引錯開，
// 而 appliedHintTurns[].turnIndex 正是 debrief「你有照提示做」責任歸屬的鍵。
const int _kMaxBubbleSplit = 4;

/// 心法的第一句＝這輪戰術（prompt 契約保證）。開頭的「Game 心法：」是固定標籤，
/// 畫面上已有燈泡圖示，重複顯示只是佔一行，這裡剝掉。
String _coachingHeadline(String coaching) {
  final stripped = coaching.trim().replaceFirst(
        RegExp(r'^(Game\s*)?心法[:：]\s*'),
        '',
      );
  final end = stripped.indexOf('。');
  if (end > 0) return stripped.substring(0, end + 1);
  return stripped;
}

/// 依換行把一則訊息拆成多顆泡。超過上限就不拆（使用者可能貼了一段長文，
/// 拆成十幾顆泡會洗版），維持原本的單泡行為。
List<String> _splitBubbles(String text) {
  final parts = text
      .split('\n')
      .map((part) => part.trim())
      .where((part) => part.isNotEmpty)
      .toList();
  if (parts.length <= 1 || parts.length > _kMaxBubbleSplit) {
    return <String>[text.trim()];
  }
  return parts;
}

/// server 在她已讀不回那一輪回的固定字串（`READ_ONLY_REPLY_TEXT`）。
/// WP4：不畫成她的泡泡，改成玩家上一則底下的小字「已讀」（LINE 的視覺語言）。
const _kReadReceiptText = '（已讀）';

bool _isReadReceipt(PracticeMessage m) =>
    !m.isFromMe && m.text.trim() == _kReadReceiptText;

/// LINE 語意：「已讀」＝她看過了，不是「已讀不回」。玩家泡泡在她之後有任何
/// 回應（含「（已讀）」）就亮；她輸入中時最後一顆先亮；封鎖那則不算看過
/// （被封鎖＝永遠不會已讀）。
bool _playerBubbleRead(
  List<PracticeMessage> messages,
  int i, {
  bool typing = false,
}) {
  if (!messages[i].isFromMe) return false;
  if (typing && i == messages.length - 1) return true;
  for (var j = i + 1; j < messages.length; j++) {
    if (!messages[j].isFromMe && !_isBlockedLine(messages[j])) return true;
  }
  return false;
}

class _ReadReceipt extends StatelessWidget {
  const _ReadReceipt({this.inline = false});

  /// true＝疊在玩家泡泡的時間上方（`_Bubble.readReceipt`）；false＝獨立一行
  /// （上一則不是玩家泡泡時的保底）。
  final bool inline;

  @override
  Widget build(BuildContext context) {
    final text = Text(
      '已讀',
      key: const ValueKey('practice-read-receipt'),
      style: AppTypography.caption.copyWith(color: AppColors.chatMetaGrey),
    );
    if (inline) return text;
    return Align(
      alignment: Alignment.centerRight,
      child: Padding(
        padding: const EdgeInsets.only(right: 4, bottom: 4),
        child: text,
      ),
    );
  }
}

/// Phase 5 WP6：她封鎖你之後 server 每一輪都回固定字串（`kPracticeBlockedReplyText`）。
/// 不畫成她的泡泡——這不是一句話，是這場的終局，改成置中的系統字。
bool _isBlockedLine(PracticeMessage m) =>
    !m.isFromMe && m.text.trim() == kPracticeBlockedReplyText;

class _BlockedLine extends StatelessWidget {
  const _BlockedLine();

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Center(
        child: Text(
          '她已封鎖你',
          key: const ValueKey('practice-blocked-line'),
          textAlign: TextAlign.center,
          style: AppTypography.caption.copyWith(
            color: AppColors.chatMetaGrey,
          ),
        ),
      ),
    );
  }
}

class _Bubble extends StatefulWidget {
  const _Bubble({
    required this.message,
    this.stagger = false,
    this.repliesRevealing,
    this.grouped = false,
    this.readReceipt = false,
    this.girl,
  });
  final PracticeMessage message;
  final PracticeGirlProfile? girl;

  /// WP4：下一則是她的「（已讀）」→ 已讀小字疊在這顆泡泡的時間上方（LINE 排法）。
  final bool readReceipt;

  /// 只有畫面上最新的一則會逐則跳出（間隔 1 秒），歷史訊息直接全顯示。
  final bool stagger;

  /// 開始逐則跳就加一，最後一則真的出來（或這顆泡泡不在了）就減一。
  final ValueNotifier<int>? repliesRevealing;

  /// WP4：跟上一則同一個人 → 貼緊（間距 4）、不重複頭像與尾巴；
  /// 換人 → 間距 12。
  final bool grouped;

  @override
  State<_Bubble> createState() => _BubbleState();
}

class _BubbleState extends State<_Bubble> {
  late List<String> _parts;
  late int _visible;
  Timer? _timer;

  /// 加過的那個計數器：減的時候找同一個，就算上層換了一個新的也不會減錯。
  ValueNotifier<int>? _counted;

  @override
  void initState() {
    super.initState();
    _parts = _splitBubbles(widget.message.text);
    // stagger 只在 widget 首次建立時決定，之後不重播：捲動或其他訊息進來
    // 造成的 rebuild 不該讓舊訊息再演一次。
    final shouldStagger = widget.stagger && _parts.length > 1;
    _visible = shouldStagger ? 1 : _parts.length;
    if (shouldStagger) {
      _counted = widget.repliesRevealing;
      _counted?.value++;
      _timer = Timer.periodic(const Duration(seconds: 1), (timer) {
        if (!mounted) {
          timer.cancel();
          return;
        }
        setState(() => _visible++);
        if (_visible >= _parts.length) _stopRevealing();
      });
    }
  }

  void _stopRevealing() {
    _timer?.cancel();
    _timer = null;
    final counted = _counted;
    if (counted == null) return;
    _counted = null;
    counted.value--;
  }

  // 同一個位置換成另一則訊息（例如從「最近練習」換到別場，兩場的泡泡排在同樣的位置）：
  // 照新的字重新拆，整則直接顯示、不重播逐顆跳出；舊的那則還在逐顆跳的話一起停掉。
  // 沒有這段，這顆泡泡會一直顯示上一場的字。
  // 換過去那場比較長的話，多出來的那幾格是新建的泡泡，她最後那則會跟剛進聊天頁時一樣逐顆跳出一次。
  @override
  void didUpdateWidget(covariant _Bubble oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.message.text == widget.message.text) return;
    _stopRevealing();
    _parts = _splitBubbles(widget.message.text);
    _visible = _parts.length;
  }

  @override
  void dispose() {
    _stopRevealing();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final message = widget.message;
    final isMe = message.isFromMe;
    final shown = _parts.take(_visible).toList();
    final sentAt = message.sentAt;
    // WP4 時間戳：只掛在最後一顆泡旁邊（已讀疊在時間上方），跟 LINE 一樣。
    Widget? meta(int index) {
      if (index != shown.length - 1) return null;
      if (sentAt == null && !widget.readReceipt) return null;
      return Padding(
        padding: const EdgeInsets.only(bottom: 2),
        child: Column(
          crossAxisAlignment:
              isMe ? CrossAxisAlignment.end : CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (widget.readReceipt) const _ReadReceipt(inline: true),
            if (sentAt != null)
              Text(
                _lineClockLabel(sentAt),
                key: const ValueKey('practice-message-time'),
                style: AppTypography.caption.copyWith(
                  color: AppColors.chatMetaGrey,
                ),
              ),
          ],
        ),
      );
    }

    Widget part(int index) {
      final metadata = meta(index);
      final row = Row(
        mainAxisAlignment:
            isMe ? MainAxisAlignment.end : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (isMe && metadata != null) ...[
            metadata,
            const SizedBox(width: 4),
          ],
          Flexible(
            child: ChatBubble(
              isMe: isMe,
              tail: index == 0 && !widget.grouped,
              maxWidth: MediaQuery.sizeOf(context).width * 0.7,
              child: Text(
                shown[index],
                style: AppTypography.bodyMedium.copyWith(
                  color: AppColors.glassTextPrimary,
                  height: 1.4,
                ),
              ),
            ),
          ),
          if (!isMe && metadata != null) ...[
            const SizedBox(width: 4),
            metadata,
          ],
        ],
      );
      return Padding(
        // 外距包住整列，頭像靠上、時間靠下；同人 4、換人 12、分段 2。
        padding: EdgeInsets.only(
          top: index == 0 ? (widget.grouped ? 0 : 8) : 2,
          bottom: index == shown.length - 1 ? 4 : 0,
        ),
        child: !isMe && widget.girl != null
            ? ChatAvatarGutter(
                avatar: index == 0 && !widget.grouped
                    ? _PracticeBubbleAvatar(girl: widget.girl!)
                    : null,
                child: row,
              )
            : row,
      );
    }

    // 只朗讀已顯示的分段；每則一次說話者，時間／已讀也保留且不重複。
    final semanticsLabel = [
      isMe ? '我說' : '她說',
      ...shown,
      if (widget.readReceipt) '已讀',
      if (sentAt != null) _lineClockLabel(sentAt),
    ].join('\n');
    return MergeSemantics(
      child: Semantics(
        label: semanticsLabel,
        excludeSemantics: true,
        child: Column(
          crossAxisAlignment:
              isMe ? CrossAxisAlignment.end : CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            for (var index = 0; index < shown.length; index++) part(index),
          ],
        ),
      ),
    );
  }
}

/// LINE 式時間：「上午 9:26」「下午 3:05」，用手機本地時間。
String _lineClockLabel(DateTime t) {
  final h = t.hour % 12 == 0 ? 12 : t.hour % 12;
  return '${t.hour < 12 ? '上午' : '下午'} $h:${t.minute.toString().padLeft(2, '0')}';
}

/// 圓形照片只作視覺識別，說話者由整則訊息的 Semantics 負責。
class _PracticeBubbleAvatar extends StatelessWidget {
  const _PracticeBubbleAvatar({required this.girl});
  final PracticeGirlProfile girl;

  @override
  Widget build(BuildContext context) {
    return ExcludeSemantics(
      child: PracticeGirlPhoto(
        key: const ValueKey('practice-bubble-avatar'),
        profile: girl,
        width: ChatAvatarGutter.avatarSize,
        height: ChatAvatarGutter.avatarSize,
        circle: true,
        cacheWidth: practiceGirlPhotoCacheWidth(
          context,
          width: ChatAvatarGutter.avatarSize,
          height: ChatAvatarGutter.avatarSize,
        ),
      ),
    );
  }
}

class _ThinkingBubble extends StatelessWidget {
  const _ThinkingBubble({this.girl});
  final PracticeGirlProfile? girl;

  @override
  Widget build(BuildContext context) {
    const bubble = ChatBubble(
      isMe: false,
      tail: true,
      padding: EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      child: _TypingDots(),
    );
    return Semantics(
      label: '她正在輸入',
      excludeSemantics: true,
      child: Align(
        alignment: Alignment.centerLeft,
        child: Padding(
          // 上一則底部 4 ＋這裡 8＝換人的 12。
          padding: const EdgeInsets.only(top: 8, bottom: 4),
          child: girl == null
              ? bubble
              : ChatAvatarGutter(
                  avatar: _PracticeBubbleAvatar(girl: girl!),
                  child: bubble,
                ),
        ),
      ),
    );
  }
}

/// WP4：她「輸入中」的三點動畫（LINE 的視覺語言），取代轉圈。
/// 三顆點輪流上下 4px，一輪 900ms；reduce-motion 時靜止顯示三顆點。
class _TypingDots extends StatefulWidget {
  const _TypingDots();

  @override
  State<_TypingDots> createState() => _TypingDotsState();
}

class _TypingDotsState extends State<_TypingDots>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 900),
  );

  @override
  void initState() {
    super.initState();
    if (!WidgetsBinding
        .instance.platformDispatcher.accessibilityFeatures.disableAnimations) {
      _controller.repeat();
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _controller,
      builder: (context, _) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < 3; i++) ...[
            if (i > 0) const SizedBox(width: 4),
            Transform.translate(
              // 每顆點相位差 1/3，正弦波只取上半（0～4px）。
              offset: Offset(
                0,
                -4 *
                    math.max(
                      0.0,
                      math.sin(
                        (_controller.value - i / 3) * 2 * math.pi,
                      ),
                    ),
              ),
              child: Container(
                width: 6,
                height: 6,
                decoration: const BoxDecoration(
                  color: AppColors.primaryDark,
                  shape: BoxShape.circle,
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

// ── 錯誤 / 額度橫幅 ───────────────────────────────────────────────────
class _ErrorBanner extends StatelessWidget {
  const _ErrorBanner({
    required this.message,
    required this.upgradeLabel,
    required this.showUpgrade,
    required this.onUpgrade,
    required this.onDismiss,
  });

  final String message;
  final String upgradeLabel;
  final bool showUpgrade;
  final VoidCallback onUpgrade;
  final VoidCallback onDismiss;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.error.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppColors.error.withValues(alpha: 0.35)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              message,
              style: AppTypography.bodySmall.copyWith(
                color: AppColors.onBackgroundPrimary,
                height: 1.4,
              ),
            ),
          ),
          if (showUpgrade)
            TextButton(
              onPressed: onUpgrade,
              child: Text(
                upgradeLabel,
                style: AppTypography.labelMedium.copyWith(
                  color: AppColors.ctaStart,
                  fontWeight: FontWeight.w700,
                ),
              ),
            )
          else
            IconButton(
              icon: const Icon(Icons.close, size: 18),
              color: AppColors.onBackgroundSecondary,
              onPressed: onDismiss,
            ),
        ],
      ),
    );
  }
}

// ── 底部輸入 / 動作列 ─────────────────────────────────────────────────
class _BottomBar extends StatelessWidget {
  const _BottomBar({
    required this.state,
    required this.inputController,
    required this.inputFocusNode,
    required this.isDebriefing,
    required this.showStartCta,
    required this.onStartChat,
    required this.onSend,
    required this.onEndPractice,
    required this.onRequestHint,
    required this.onHintApplied,
    required this.onFinish,
    required this.onContinueSamePartner,
    required this.onNewPartner,
    required this.onRestart,
    required this.onOpenQuote,
    required this.onCancelQuote,
    required this.setupStep,
    required this.repliesRevealing,
    required this.temperatureCue,
    required this.hintCue,
    required this.hintButtonKey,
  });

  final PracticeChatState state;
  final TextEditingController inputController;
  final FocusNode inputFocusNode;
  final bool isDebriefing;

  /// 首屏（資料卡）狀態：不給輸入框，只給「開始和她聊」CTA。
  final bool showStartCta;

  /// 首屏上 Sydney 的引導走到哪一步；null＝不引導。
  final PracticeGuideStep? setupStep;

  /// 還有幾則回覆在一顆一顆跳出來（見 [_TemperatureMeter]）。
  final ValueNotifier<int> repliesRevealing;

  /// 排在溫度計上面的第 17 幕、排在提示面板上面的第 18 幕；沒有就是 null。
  final Widget? temperatureCue;
  final Widget? hintCue;
  final GlobalKey hintButtonKey;
  final VoidCallback onStartChat;
  final VoidCallback onSend;
  final VoidCallback onEndPractice;
  final VoidCallback onRequestHint;
  final ValueChanged<PracticeHintReply> onHintApplied;
  final VoidCallback onFinish;
  final VoidCallback onContinueSamePartner;
  final VoidCallback onNewPartner;
  final VoidCallback onRestart;

  /// 引用列（生活圈私訊引用，PR-9c）：點列看貼文、✕ 取消。
  final ValueChanged<PracticeChatQuote> onOpenQuote;
  final VoidCallback onCancelQuote;

  @override
  Widget build(BuildContext context) {
    // 已看到拆解卡 → 收尾或續玩同一位（Eric 決策：續玩當主鈕）。
    if (state.debrief != null) {
      return _DebriefActionsBar(
        state: state,
        onContinueSamePartner: onContinueSamePartner,
        onNewPartner: onNewPartner,
        onRestart: onRestart,
        onFinish: onFinish,
      );
    }

    if (state.debriefFailed) {
      return _DebriefFailedActionsBar(
        retryable: state.debriefRetryable,
        onRetry: onEndPractice,
        onFinish: onFinish,
      );
    }

    // 拆解中。
    if (isDebriefing) {
      return _BarContainer(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            BrandPrimaryButton(
              label: '教練拆解中…',
              isLoading: true,
              onPressed: () {},
            ),
            const SizedBox(height: 8),
            const PracticeWaitProgress(
              key: ValueKey('practice-debrief-wait-progress'),
              stages: [
                PracticeWaitStage(minSeconds: 0, label: '教練正在回顧整局對話…'),
                PracticeWaitStage(minSeconds: 10, label: '正在整理亮點和可以更好的地方…'),
                PracticeWaitStage(minSeconds: 25, label: '快好了，正在做最後檢查…'),
              ],
            ),
          ],
        ),
      );
    }

    // Phase 5 WP6：她封鎖你＝終局。不給輸入框（server 也會擋，這是雙保險），
    // 只留一條路：看教練拆解。要排在 partnerCheckedOut 提示之前。
    if (state.partnerBlocked) {
      return _BarContainer(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              '她已封鎖你，這場結束了',
              key: const ValueKey('practice-partner-blocked'),
              style: AppTypography.caption.copyWith(
                color: AppColors.onBackgroundSecondary,
              ),
            ),
            const SizedBox(height: 8),
            BrandPrimaryButton(label: '看教練拆解', onPressed: onEndPractice),
          ],
        ),
      );
    }

    // 已聊滿 20 回合 → 引導看拆解。
    if (state.sessionComplete) {
      return _BarContainer(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              // 舊場次也可能提早結束（例如拆解已停用），沒聊滿就不說聊滿。
              state.aiReplyCount >= kMaxPracticeAiReplies
                  ? '這場練習已聊滿 20 回合'
                  : '這場練習已結束',
              style: AppTypography.caption.copyWith(
                color: AppColors.onBackgroundSecondary,
              ),
            ),
            const SizedBox(height: 8),
            BrandPrimaryButton(label: '看教練拆解', onPressed: onEndPractice),
          ],
        ),
      );
    }

    // 一般聊天輸入。
    final canSend = state.canSend;
    final quotaLabel = state.aiReplyCount == 0
        ? '首次 AI 回覆成功才扣 1 則'
        : '開聊已扣 1 則・還能聊 ${state.remainingReplies} 回合';
    // 首屏：輸入框換成一顆 CTA。第一句的門檻不是「有沒有輸入框」，是「要不要
    // 開始」——先把資料卡看完，按下去才進對話框（見 _openChat）。
    if (showStartCta) {
      final guided = setupStep != null;
      // 第一步還在看設定：開聊鈕調暗、按不到；第二步指著它。
      final reading = setupStep == PracticeGuideStep.setup;
      final pointing = setupStep == PracticeGuideStep.start;
      return _BarContainer(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // 引導時溫度計在上面那一塊（[PracticeSetupStage]）。
            if (state.isAssistedLearningMode && !guided) ...[
              _TemperatureMeter(state: state),
              const SizedBox(height: 12),
            ],
            PracticeSetupGuideQuotaRow(
              step: setupStep,
              child: _GuideDim(
                dimmed: reading,
                spoken: !reading,
                child: Semantics(
                  container: guided,
                  sortKey: guided
                      ? const OrdinalSortKey(PracticeSetupGuide.quotaOrder)
                      : null,
                  child: Text(
                    quotaLabel,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 8),
            PracticeGuideRing(
              visible: pointing,
              radius: 999,
              inset: const EdgeInsets.all(4),
              child: _GuideDim(
                dimmed: reading,
                touchable: !reading,
                spoken: !reading,
                child: Semantics(
                  container: guided,
                  sortKey: guided
                      ? const OrdinalSortKey(PracticeSetupGuide.actionOrder)
                      : null,
                  child: BrandPrimaryButton(
                    key: const ValueKey('practice-start-chat-cta'),
                    label: '開始和她聊',
                    // 句尾的 🤓 走 Tabler icon（2026-08-17 Eric 拍板：不用 iOS
                    // emoji），位置維持在文案後面。
                    trailingIcon: TablerIcons.mood_nerd,
                    onPressed: canSend ? onStartChat : null,
                  ),
                ),
              ),
            ),
          ],
        ),
      );
    }

    void useHintReply(PracticeHintReply reply) {
      inputController.text = reply.text;
      inputController.selection = TextSelection.collapsed(
        offset: inputController.text.length,
      );
      onHintApplied(reply);
      inputFocusNode.requestFocus();
    }

    return _BarContainer(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Phase 4.5c 刀 3／Phase 5 WP5：她說「先忙了」或只回已讀之後，玩家
          // 再丟也拿不到回應——沒有這一段他不知道這場其實該收了。提示＋一顆
          // 「看教練拆解」導向檢討；輸入框仍然可以打字送出（不鎖、不自動結束）。
          if (state.partnerCheckedOut) ...[
            Text(
              // 已讀不回跟「先去忙了」是兩種收場，文案分開，玩家才知道發生了什麼。
              state.partnerStatus == 'read_only'
                  ? '她已讀沒回，這場可以結束練習看拆解'
                  : '她先去忙了，這場可以結束練習看拆解',
              key: const ValueKey('practice-partner-checked-out'),
              style: AppTypography.caption.copyWith(
                color: AppColors.onBackgroundSecondary,
              ),
            ),
            const SizedBox(height: 8),
            BrandPrimaryButton(
              key: const ValueKey('practice-partner-checked-out-debrief'),
              label: '看教練拆解',
              onPressed: state.canDebrief ? onEndPractice : null,
            ),
            const SizedBox(height: 8),
          ],
          if (state.isAssistedLearningMode) ...[
            if (temperatureCue case final cue?) Flexible(child: cue),
            PracticeGuideRing(
              visible: temperatureCue != null,
              radius: 18,
              child: _TemperatureMeter(
                state: state,
                repliesRevealing: repliesRevealing,
              ),
            ),
            const SizedBox(height: 8),
          ],
          if (state.isAssistedLearningMode && state.messages.isNotEmpty) ...[
            if (hintCue case final cue?) Flexible(child: cue),
            _HintCoachPanel(
              state: state,
              buttonKey: hintButtonKey,
              highlighted: hintCue != null,
              onRequestHint: onRequestHint,
              onUseReply: useHintReply,
              onEndPractice: onEndPractice,
            ),
            const SizedBox(height: 8),
          ],
          // iPhone 鍵盤沒有收起鍵：聚焦時給明確退出動作。資料入口一律在 header
          // 的 compact identity 列（點開 profile sheet），這裡不重複。
          ListenableBuilder(
            listenable: inputFocusNode,
            builder: (context, _) {
              if (!inputFocusNode.hasFocus) return const SizedBox.shrink();
              return Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton.icon(
                      key: const ValueKey('practice-dismiss-keyboard'),
                      onPressed: () => inputFocusNode.unfocus(),
                      icon: const Icon(Icons.keyboard_hide_outlined, size: 15),
                      label: const Text('收起鍵盤'),
                      style: TextButton.styleFrom(
                        foregroundColor: AppColors.onBackgroundSecondary,
                        visualDensity: VisualDensity.compact,
                        padding: const EdgeInsets.symmetric(horizontal: 8),
                      ),
                    ),
                  ],
                ),
              );
            },
          ),
          Row(
            children: [
              Expanded(
                child: Text(
                  quotaLabel,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: AppTypography.caption.copyWith(
                    color: AppColors.onBackgroundSecondary,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              if (state.canDebrief)
                TextButton.icon(
                  onPressed: onEndPractice,
                  icon: const Icon(Icons.flag_outlined, size: 16),
                  label: const Text('結束練習'),
                  style: TextButton.styleFrom(
                    foregroundColor: AppColors.ctaStart,
                  ),
                ),
            ],
          ),
          const SizedBox(height: 4),
          // 從她的貼文按 ✈︎ 進來、還沒送出：輸入框上方的引用列（9.2 第 1 點）。輸入鎖住
          // （已按結束練習）時不顯示，引用先停著。
          if (state.pendingQuote case final quote?
              when quote.profileId == state.girl?.profileId && !state.ended)
            PracticeChatQuoteBar(
              quote: quote,
              girl: state.girl,
              onOpen: () => onOpenQuote(quote),
              onCancel:
                  state.isSending || state.isHintLoading ? null : onCancelQuote,
            ),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                // 聚焦時輕微抬升＋品牌橘光暈，跟送出鈕呼應（默認只留淡陰影）。
                child: ListenableBuilder(
                  listenable: inputFocusNode,
                  builder: (context, child) => AnimatedContainer(
                    duration: AppMotion.state,
                    curve: AppMotion.easeOut,
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(24),
                      boxShadow: inputFocusNode.hasFocus
                          ? [
                              BoxShadow(
                                color:
                                    AppColors.ctaStart.withValues(alpha: 0.22),
                                blurRadius: 14,
                                offset: const Offset(0, 3),
                              ),
                            ]
                          : [
                              BoxShadow(
                                color: Colors.black.withValues(alpha: 0.18),
                                blurRadius: 8,
                                offset: const Offset(0, 2),
                              ),
                            ],
                    ),
                    child: child,
                  ),
                  child: TextField(
                    controller: inputController,
                    focusNode: inputFocusNode,
                    enabled: canSend,
                    minLines: 1,
                    maxLines: 4,
                    maxLength: 240,
                    // Return 鍵＝換行，不是送出（Eric 2026-08-12）：自己打字時也要能
                    // 連發短訊，換行在畫面上就拆成多顆泡、一秒一顆（見 _Bubble）。
                    // 送出一律走右邊的 _SendButton，跟 LINE／WhatsApp 的手感一致。
                    textInputAction: TextInputAction.newline,
                    style: AppTypography.bodyMedium.copyWith(
                      color: AppColors.onBackgroundPrimary,
                    ),
                    decoration: InputDecoration(
                      hintText:
                          state.messages.isEmpty ? '傳出你的第一句開場白…' : '輸入訊息…',
                      counterText: '',
                      hintStyle: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundSecondary
                            .withValues(alpha: 0.85),
                      ),
                      filled: true,
                      fillColor: Colors.white.withValues(alpha: 0.12),
                      contentPadding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 12,
                      ),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(24),
                        borderSide: BorderSide(
                          color: Colors.white.withValues(alpha: 0.18),
                        ),
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(24),
                        borderSide: BorderSide(
                          color: Colors.white.withValues(alpha: 0.18),
                        ),
                      ),
                      focusedBorder: const OutlineInputBorder(
                        borderRadius: BorderRadius.all(Radius.circular(24)),
                        borderSide: BorderSide(
                          color: AppColors.ctaStart,
                          width: 1.4,
                        ),
                      ),
                      disabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(24),
                        borderSide: BorderSide(
                          color: Colors.white.withValues(alpha: 0.10),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              // 空字串灰階、有字才亮橘：用狀態變化引導「打字→送出」。
              ValueListenableBuilder<TextEditingValue>(
                valueListenable: inputController,
                builder: (context, value, _) => _SendButton(
                  enabled: canSend && value.text.trim().isNotEmpty,
                  onTap: onSend,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _TemperatureMeter extends StatefulWidget {
  const _TemperatureMeter({required this.state, this.repliesRevealing});

  final PracticeChatState state;

  /// 還有幾則回覆在一顆一顆跳出來。省略＝這裡沒有對話，永遠直接顯示。
  final ValueNotifier<int>? repliesRevealing;

  @override
  State<_TemperatureMeter> createState() => _TemperatureMeterState();
}

class _TemperatureMeterState extends State<_TemperatureMeter> {
  late PracticeChatState _shown = widget.state;

  /// 她這一輪分好幾則、還沒全部出來：先留著上一輪的畫面。
  bool _waiting = false;

  @override
  void initState() {
    super.initState();
    widget.repliesRevealing?.addListener(_showWhenRevealed);
  }

  // 分數比她的話先出來，等於先告訴玩家這句好不好。所以她這一輪分好幾則時，等最後一則
  // 真的出現才換；自己不數秒，切到背景、捲走、換一場都不會跟泡泡對不上。
  // 等的時候玩家又送出、換了一場、重來，就不等了，直接照現在的狀態。
  // 留著的只有「上一輪的畫面」，放行時一律拿當下的狀態，所以舊的那次蓋不掉新的。
  @override
  void didUpdateWidget(covariant _TemperatureMeter oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.repliesRevealing != widget.repliesRevealing) {
      oldWidget.repliesRevealing?.removeListener(_showWhenRevealed);
      widget.repliesRevealing?.addListener(_showWhenRevealed);
    }
    final before = oldWidget.state;
    final next = widget.state;
    final sameSession = next.sessionId == before.sessionId;
    final replied = sameSession &&
        !next.isSending &&
        next.aiReplyCount > before.aiReplyCount &&
        next.messages.isNotEmpty;
    if (replied && _splitBubbles(next.messages.last.text).length > 1) {
      _waiting = true;
      // 她的泡泡比溫度計晚一步建立；這一格畫完還沒有人在跳（捲到上面去了），就不等。
      _showWhenRevealed();
      return;
    }
    if (_waiting && sameSession && !next.isSending) return;
    _waiting = false;
    _shown = next;
  }

  void _showWhenRevealed() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_waiting) return;
      if ((widget.repliesRevealing?.value ?? 0) > 0) return;
      setState(() {
        _waiting = false;
        _shown = widget.state;
      });
    });
  }

  @override
  void dispose() {
    widget.repliesRevealing?.removeListener(_showWhenRevealed);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final state = _shown;
    final score = (state.temperatureScore ??
            initialPracticeTemperatureScore(state.difficulty))
        .clamp(0, 100)
        .toInt();
    // 顏色由 server 回的 band 驅動；band 缺席（還原/舊快照）才用 score 鏡像兜底。
    final color = practiceTemperatureColor(
      score: score,
      band: state.temperatureBand,
    );
    final delta = state.lastTemperatureDelta;
    final signalText = practiceTemperatureSignalText(
      delta: delta,
      score: score,
      reason: state.temperatureReason,
    );
    final stageText = practiceStageText(
      familiarity: state.familiarityScore,
      stageLabel: state.relationshipStageLabel ??
          kInitialPracticeRelationshipStageLabel,
    );

    return Container(
      key: const ValueKey('practice-temperature-meter'),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: AppColors.brandSurface2.withValues(alpha: 0.44),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: color.withValues(alpha: 0.34)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Icon(Icons.thermostat, size: 17, color: color),
              const SizedBox(width: 6),
              Text(
                '升溫 $score',
                style: AppTypography.caption.copyWith(
                  color: AppColors.onBackgroundPrimary,
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(width: 8),
              Flexible(
                child: Text(
                  stageText,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTypography.caption.copyWith(
                    color: color,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              if (delta != null)
                Text(
                  delta == 0 ? '±0' : '${delta > 0 ? '+' : ''}$delta',
                  style: AppTypography.caption.copyWith(
                    color: delta > 0
                        ? AppColors.success
                        : delta < 0
                            ? AppColors.info
                            : AppColors.onBackgroundSecondary,
                    fontWeight: FontWeight.w800,
                  ),
                ),
            ],
          ),
          const SizedBox(height: 8),
          ClipRRect(
            borderRadius: BorderRadius.circular(999),
            child: LinearProgressIndicator(
              minHeight: 6,
              value: score / 100,
              color: color,
              backgroundColor:
                  AppColors.onBackgroundSecondary.withValues(alpha: 0.14),
            ),
          ),
          // PR #88 G1：送出後到她回覆前「+N」先拿掉，這一列改成隱形但保留高度，
          // 溫度計和上方對話才不會每輪先縮一行、再長回來。
          if (signalText != null || state.isSending) ...[
            const SizedBox(height: 6),
            Visibility(
              visible: signalText != null,
              maintainSize: true,
              maintainAnimation: true,
              maintainState: true,
              child: Row(
                children: [
                  Icon(Icons.insights, size: 14, color: color),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Text(
                      signalText ?? '',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.caption.copyWith(
                        color: AppColors.onBackgroundSecondary,
                        height: 1.25,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

bool _isHintLimitReached(PracticeChatState state) =>
    state.hintLimitReached || state.hintUsedCount >= kMaxPracticeHintsPerRound;

/// 「提示」鈕現在按得動嗎：面板的那顆鈕與第 18 幕看同一份。
bool _canPressHint(PracticeChatState state) =>
    state.canRequestHint && !_isHintLimitReached(state);

class _HintCoachPanel extends StatefulWidget {
  const _HintCoachPanel({
    required this.state,
    required this.buttonKey,
    required this.highlighted,
    required this.onRequestHint,
    required this.onUseReply,
    required this.onEndPractice,
  });

  final PracticeChatState state;

  /// 掛在「提示」鈕上，第 18 幕量它在哪裡；[highlighted]＝正在講解它，圈起來。
  final GlobalKey buttonKey;
  final bool highlighted;
  final VoidCallback onRequestHint;
  final ValueChanged<PracticeHintReply> onUseReply;

  /// 「沒有可貼句」狀態的出口：這局的學習價值在拆盤，別讓使用者困在死局
  /// 重複燒提示。
  final VoidCallback onEndPractice;

  @override
  State<_HintCoachPanel> createState() => _HintCoachPanelState();
}

class _HintCoachPanelState extends State<_HintCoachPanel> {
  late bool _expanded;

  /// 提示等待分段進度（套 analysis_screen 的 stage label＋經過秒數模式）。
  /// 純時間分段，不假造伺服器進度；timer 只在 isHintLoading 期間存活，
  /// 載入結束／widget dispose 必取消（鐵則：pumpAndSettle 必收斂）。
  Timer? _hintWaitTimer;
  int _hintWaitElapsedSeconds = 0;

  @override
  void initState() {
    super.initState();
    _expanded = widget.state.hintReplies.isNotEmpty ||
        (widget.state.hintNoPasteableReason?.trim().isNotEmpty ?? false);
    _syncHintWaitTimer();
  }

  @override
  void didUpdateWidget(covariant _HintCoachPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    final receivedNewHint = widget.state.hintUsedCount !=
            oldWidget.state.hintUsedCount ||
        widget.state.hintReplies.length != oldWidget.state.hintReplies.length;
    final reason = widget.state.hintNoPasteableReason?.trim() ?? '';
    final receivedNewNoPasteable = reason.isNotEmpty &&
        reason != (oldWidget.state.hintNoPasteableReason?.trim() ?? '');
    // 「沒有可貼句」是判定不是失敗——折疊起來只剩「0 種回法」會被誤讀成
    // 產生失敗（2026-08-08 Eric 實測），所以跟收到可貼句一樣自動展開。
    if ((receivedNewHint && widget.state.hintReplies.isNotEmpty) ||
        receivedNewNoPasteable) {
      _expanded = true;
    }
    _syncHintWaitTimer();
  }

  /// 同一輪已判定「沒有可貼句」還再按提示：答案不會變但照扣額度，先確認。
  /// 她一回新訊息 reason 就會清掉，確認框只擋原地重按。
  Future<void> _requestHintWithNoPasteableGuard() async {
    final reason = widget.state.hintNoPasteableReason?.trim() ?? '';
    if (reason.isEmpty) {
      widget.onRequestHint();
      return;
    }
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('再要一次提示？'),
        // 只給方向的那一種不勸他收手。再按一次若還是只有方向，不扣聊天額度（伺服器
        // costDeducted 0）；這次寫出能用的句子就照扣 1 則。字照 Bruce 2027-01-01 第 14 題。
        content: Text(
          widget.state.hintIsGuidanceOnly
              ? '再按一次會用掉 1 顆提示。如果還是只有方向，不扣聊天額度；如果給了可以傳的句子，會扣 1 則。'
              : '這輪已判定沒有可以送出的句子，教練建議先收手。\n'
                  '再按一次仍會用掉 1 顆提示、扣 1 則額度，而且判定大概率不會變。',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('取消'),
          ),
          TextButton(
            key: const ValueKey('practice-hint-recharge-confirm'),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('仍要提示'),
          ),
        ],
      ),
    );
    if (confirmed == true && mounted) {
      widget.onRequestHint();
    }
  }

  @override
  void dispose() {
    _hintWaitTimer?.cancel();
    super.dispose();
  }

  void _syncHintWaitTimer() {
    final loading = widget.state.isHintLoading;
    if (loading && _hintWaitTimer == null) {
      // 這裡不 setState：initState 不可 setState，didUpdateWidget 本來就有
      // 一次 rebuild 要來。
      _hintWaitElapsedSeconds = 0;
      _hintWaitTimer = Timer.periodic(const Duration(seconds: 1), (_) {
        if (!mounted) return;
        setState(() => _hintWaitElapsedSeconds++);
      });
    } else if (!loading && _hintWaitTimer != null) {
      _hintWaitTimer!.cancel();
      _hintWaitTimer = null;
      _hintWaitElapsedSeconds = 0;
    }
  }

  /// 0-8s → 8-20s → 20s+ 三段文案；對齊單發管線的實際階段順序
  /// （讀 transcript → 單發生成 → 機械檢查/補發），但只按時間切換。
  String get _hintWaitStageLabel {
    if (_hintWaitElapsedSeconds < 8) return '教練正在讀你們最後幾句…';
    if (_hintWaitElapsedSeconds < 20) return '正在想兩種回法…';
    return '快好了，正在做最後檢查…';
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    final hintUsedCount =
        state.hintUsedCount.clamp(0, kMaxPracticeHintsPerRound).toInt();
    final isHintLimitReached = _isHintLimitReached(state);
    final canRequest = _canPressHint(state);
    final noPasteableReason = state.hintNoPasteableReason?.trim();
    final hasNoPasteableNotice =
        noPasteableReason != null && noPasteableReason.isNotEmpty;
    // 她還想聊、只是這次沒有適合直接送出的句子：只給一句方向，不放禁止圖示、不勸他結束。
    // 三個條件都要成立（有說明、沒有可貼句、伺服器標了 guidance），否則照原本的畫面。
    final isGuidanceOnly = hasNoPasteableNotice &&
        state.hintReplies.isEmpty &&
        state.hintIsGuidanceOnly;
    final hasHint = state.hintReplies.isNotEmpty ||
        hasNoPasteableNotice ||
        (state.hintCoaching != null && state.hintCoaching!.trim().isNotEmpty);
    final isGameMode = state.learningMode == PracticeLearningMode.game;
    final hintTitle = isGameMode ? 'Game Hint' : 'Hint';
    final hintActionName = isGameMode ? '攻略' : '提示';
    final hintMoreLabel = isGameMode ? '看完整攻略' : '看完整心法';
    return Container(
      key: const ValueKey('practice-hint-panel'),
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(
        color: AppColors.brandSurface2.withValues(alpha: 0.38),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: AppColors.primaryLight.withValues(alpha: 0.24),
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  // WP4：顯示剩餘顆數，不是已用幾顆（剩餘＝上限－已用，零 server 改動）。
                  '$hintTitle 剩 ${kMaxPracticeHintsPerRound - hintUsedCount} 顆',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTypography.caption.copyWith(
                    color: AppColors.onBackgroundSecondary,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              PracticeGuideRing(
                key: widget.buttonKey,
                visible: widget.highlighted,
                radius: 999,
                inset: const EdgeInsets.symmetric(horizontal: 2, vertical: 4),
                child: TextButton.icon(
                  key: const ValueKey('practice-hint-button'),
                  onPressed:
                      canRequest ? _requestHintWithNoPasteableGuard : null,
                  icon: state.isHintLoading
                      ? const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.lightbulb_outline, size: 16),
                  label: isHintLimitReached
                      ? const Text('本場已用完')
                      : state.hintFailed
                          ? const Text('再試一次')
                          : Text.rich(
                              TextSpan(
                                text: hintActionName,
                                // 這一輪的提示已付費時，重新產生不再扣。
                                children: state.hasRetiredHintForCurrentTurn
                                    ? null
                                    : const [
                                        // 價格標籤：不設顏色，按鈕停用時一起變灰。
                                        TextSpan(
                                          // Bruce 2027-01-01 第 14 題：只給一句方向的
                                          // 那一顆不扣聊天額度，所以寫「最多」。
                                          text: ' 最多扣 1 則',
                                          style: TextStyle(fontSize: 12),
                                        ),
                                      ],
                              ),
                            ),
                  style: TextButton.styleFrom(
                    foregroundColor: AppColors.primaryLight,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    minimumSize: const Size(0, 30),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                ),
              ),
              if (hasHint) ...[
                const SizedBox(width: 2),
                IconButton(
                  key: const ValueKey('practice-hint-toggle-button'),
                  onPressed: () => setState(() => _expanded = !_expanded),
                  icon: Icon(
                    _expanded
                        ? Icons.keyboard_arrow_up
                        : Icons.keyboard_arrow_down,
                    size: 20,
                  ),
                  color: AppColors.onBackgroundSecondary,
                  tooltip: _expanded ? '收合提示' : '展開提示',
                  constraints: const BoxConstraints.tightFor(
                    width: 32,
                    height: 32,
                  ),
                  padding: EdgeInsets.zero,
                ),
              ],
            ],
          ),
          if (state.isHintLoading) ...[
            const SizedBox(height: 4),
            Row(
              key: const ValueKey('practice-hint-wait-progress'),
              children: [
                Icon(
                  Icons.hourglass_top,
                  size: 14,
                  color: AppColors.primaryLight,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    '$_hintWaitStageLabel（$_hintWaitElapsedSeconds 秒）',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                      height: 1.35,
                    ),
                  ),
                ),
              ],
            ),
          ],
          if (isHintLimitReached) ...[
            const SizedBox(height: 4),
            Row(
              children: [
                Icon(
                  Icons.lock_outline,
                  size: 14,
                  color: AppColors.onBackgroundSecondary,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    '本場提示已用完，先用自己的話試著回覆。',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                      height: 1.35,
                    ),
                  ),
                ),
              ],
            ),
          ],
          if (state.hintFailed && !isHintLimitReached) ...[
            const SizedBox(height: 4),
            Row(
              key: const ValueKey('practice-hint-retry-message'),
              children: [
                Icon(
                  Icons.refresh,
                  size: 14,
                  color: AppColors.warning,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    '$hintTitle 暫時沒有成功產生，請再試一次。',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                      height: 1.35,
                    ),
                  ),
                ),
              ],
            ),
          ],
          if (hasHint && !_expanded) ...[
            const SizedBox(height: 4),
            Row(
              key: const ValueKey('practice-hint-collapsed-summary'),
              children: [
                Icon(
                  Icons.lightbulb_outline,
                  size: 14,
                  color: AppColors.primaryLight,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    isGuidanceOnly
                        ? noPasteableReason
                        : hasNoPasteableNotice
                            ? '這輪沒有可以送出的訊息'
                            : '已產生 ${state.hintReplies.length} 種回法',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                ),
              ],
            ),
          ],
          if (_expanded && state.hintReplies.isNotEmpty) ...[
            const SizedBox(height: 8),
            for (var i = 0; i < state.hintReplies.length; i++) ...[
              _HintReplyButton(
                key: ValueKey('practice-hint-reply-$i'),
                reply: state.hintReplies[i],
                onTap: () {
                  setState(() => _expanded = false);
                  widget.onUseReply(state.hintReplies[i]);
                },
              ),
              if (i != state.hintReplies.length - 1) const SizedBox(height: 6),
            ],
          ],
          // 她已封鎖／要求停止聯絡：沒有可貼句是合法結果，不是失敗。刻意用
          // 小字並與可貼句按鈕明確區隔——它是說明不是話術，不該被複製貼出去
          //（Eric 2026-08-05 指示）。
          if (_expanded && isGuidanceOnly) ...[
            const SizedBox(height: 8),
            Row(
              key: const ValueKey('practice-hint-guidance'),
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  Icons.chat_bubble_outline,
                  size: 16,
                  color: AppColors.primaryLight,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    noPasteableReason,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                      height: 1.35,
                    ),
                  ),
                ),
              ],
            ),
          ],
          if (_expanded && hasNoPasteableNotice && !isGuidanceOnly) ...[
            const SizedBox(height: 8),
            Row(
              key: const ValueKey('practice-hint-no-pasteable'),
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  Icons.block_outlined,
                  size: 14,
                  color:
                      AppColors.onBackgroundSecondary.withValues(alpha: 0.75),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    noPasteableReason,
                    style: AppTypography.caption.copyWith(
                      fontSize: 12,
                      color: AppColors.onBackgroundSecondary
                          .withValues(alpha: 0.85),
                      height: 1.35,
                    ),
                  ),
                ),
              ],
            ),
            // 死局的正確出口：這局的學習價值在拆盤（結束卡會指出關鍵轉折與
            // 下次第一句），別讓使用者原地重按提示。
            const SizedBox(height: 4),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                key: const ValueKey('practice-hint-end-practice'),
                onPressed: widget.onEndPractice,
                icon: const Icon(Icons.flag_outlined, size: 14),
                label: const Text('結束練習，看拆盤'),
                style: TextButton.styleFrom(
                  foregroundColor: AppColors.primaryLight,
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  minimumSize: const Size(0, 28),
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
              ),
            ),
          ],
          // 只給方向時照規格只出現那一句：不重複教練說明，也沒有「看完整心法」。
          if (_expanded &&
              !isGuidanceOnly &&
              state.hintCoaching != null &&
              state.hintCoaching!.trim().isNotEmpty) ...[
            const SizedBox(height: 8),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  Icons.psychology_alt_outlined,
                  size: 16,
                  color: AppColors.warning,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      // 心法只留第一句（2026-08-11 Eric 拍板）：prompt 契約已
                      // 要求 coaching 第一句就是「這輪戰術」，所以取到第一個
                      // 句號即可，比硬截兩行更完整可讀；其餘進「看完整心法」。
                      Text(
                        _coachingHeadline(state.hintCoaching!),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: AppTypography.caption.copyWith(
                          color: AppColors.onBackgroundSecondary,
                          height: 1.35,
                        ),
                      ),
                      const SizedBox(height: 2),
                      TextButton(
                        key: const ValueKey('practice-hint-coaching-more'),
                        onPressed: () => _showCoachingSheet(
                          context,
                          state.hintCoaching!.trim(),
                          isGameMode: isGameMode,
                        ),
                        style: TextButton.styleFrom(
                          foregroundColor: AppColors.primaryLight,
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(0, 28),
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                        child: Text(hintMoreLabel),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  void _showCoachingSheet(
    BuildContext context,
    String coaching, {
    required bool isGameMode,
  }) {
    showAppSheet<void>(
      context: context,
      backgroundColor: AppColors.brandInk,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (context) => SafeArea(
        child: Padding(
          key: const ValueKey('practice-hint-coaching-sheet'),
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  isGameMode ? 'Game 攻略' : '回覆心法',
                  style: AppTypography.titleMedium.copyWith(
                    color: AppColors.onBackgroundPrimary,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 12),
                Text(
                  coaching,
                  key: const ValueKey('practice-hint-coaching-sheet-text'),
                  style: AppTypography.bodyMedium.copyWith(
                    color: AppColors.onBackgroundPrimary,
                    height: 1.55,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _HintReplyButton extends StatelessWidget {
  const _HintReplyButton({
    super.key,
    required this.reply,
    required this.onTap,
  });

  final PracticeHintReply reply;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final accent = reply.type == PracticeHintReplyType.warmUp
        ? AppColors.ctaStart
        : AppColors.info;
    return Material(
      color: accent.withValues(alpha: 0.10),
      borderRadius: BorderRadius.circular(18),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Icon(Icons.auto_fix_high, size: 14, color: accent),
                  const SizedBox(width: 4),
                  Expanded(
                    child: Text(
                      reply.label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.caption.copyWith(
                        color: accent,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(
                      color: accent.withValues(alpha: 0.16),
                      borderRadius: BorderRadius.circular(999),
                      border: Border.all(
                        color: accent.withValues(alpha: 0.28),
                      ),
                    ),
                    child: Text(
                      '套用',
                      style: AppTypography.caption.copyWith(
                        color: accent,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              // 分則預覽：Hint 可貼句可能是 2-4 則短訊（換行分則）。原本
              // maxLines: 2 + ellipsis 會把第三則吃掉，使用者看不到全文就
              // 不敢按套用，等於廢掉分則功能。改成一則一小格全部顯示——
              // 每則只有 4-15 字，三則加起來比舊版單則還短，卡片不會變高。
              for (final part in _splitBubbles(reply.text))
                Container(
                  margin: const EdgeInsets.only(bottom: 3),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 4,
                  ),
                  decoration: BoxDecoration(
                    color: accent.withValues(alpha: 0.10),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Text(
                    part,
                    style: AppTypography.bodySmall.copyWith(
                      color: AppColors.onBackgroundPrimary,
                      height: 1.3,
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

class _DebriefFailedActionsBar extends StatelessWidget {
  const _DebriefFailedActionsBar({
    required this.retryable,
    required this.onRetry,
    required this.onFinish,
  });

  final bool retryable;
  final VoidCallback onRetry;
  final VoidCallback onFinish;

  @override
  Widget build(BuildContext context) {
    return _BarContainer(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            retryable ? '拆解卡暫時沒有產生' : '這場練習已結束',
            textAlign: TextAlign.center,
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary,
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 8),
          if (retryable)
            Row(
              children: [
                Expanded(
                  child: BrandPrimaryButton(
                    label: '再試一次',
                    onPressed: onRetry,
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: BrandSecondaryButton(
                    label: '完成',
                    onPressed: onFinish,
                  ),
                ),
              ],
            )
          else
            BrandPrimaryButton(
              label: '完成',
              onPressed: onFinish,
            ),
        ],
      ),
    );
  }
}

// ── 拆解後動作列：續玩同一位（主）＋ 去圖鑑換人／完成（次）─────────────
// 續聊不再以 3 輪封頂；每次續聊開新 billing session，但保留同一位與前文脈絡。
// 換人＝導回角色圖鑑翻牌（Task 5：翻牌觸發點唯一收斂圖鑑）。
// 她封鎖你的那一場不給續聊同一位（Bruce 2026-12-11）：接著聊會帶著她那則「已封鎖」，
// 新的一段一開始就鎖住輸入、也進不了拆解。付費與 Free 都一樣，按鈕和下面那行說明一起拿掉，
// 只留重新開始或換人，以及完成。
class _DebriefActionsBar extends ConsumerWidget {
  const _DebriefActionsBar({
    required this.state,
    required this.onContinueSamePartner,
    required this.onNewPartner,
    required this.onRestart,
    required this.onFinish,
  });

  final PracticeChatState state;
  final VoidCallback onContinueSamePartner;
  final VoidCallback onNewPartner;
  final VoidCallback onRestart;
  final VoidCallback onFinish;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isFreeUser = ref.watch(
      subscriptionProvider.select((subscription) => subscription.isFreeUser),
    );
    final trial = ref.watch(practiceFreeTrialStatusProvider).valueOrNull;
    // 開關沒開時不提場次；用完了就不給重新開始，留原本的換人入口。
    final canRestart = trial != null && trial.enforced && trial.remaining > 0;
    return _BarContainer(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (!state.partnerBlocked) ...[
            BrandPrimaryButton(
              // 目前 client 只有 persona 型別標籤、無女孩名字（name batch 未接），
              // 用「續聊同一位」避免「和慢熱上班族續聊」這種怪句；name 接上再改。
              label: '續聊同一位',
              onPressed: onContinueSamePartner,
            ),
            const SizedBox(height: 6),
            Text(
              isFreeUser ? '她還記得你，升級就能接著聊' : '再扣 1 則，最多再聊 20 回合（她會記得前面的對話）',
              textAlign: TextAlign.center,
              style: AppTypography.caption.copyWith(
                color: AppColors.onBackgroundSecondary,
              ),
            ),
            const SizedBox(height: 12),
          ],
          if (canRestart) ...[
            // 字比較長，半寬放不下（320pt、大字級都會溢出），各佔一行。
            BrandSecondaryButton(
              label: '重新開始（用掉 1 場）',
              onPressed: onRestart,
            ),
            const SizedBox(height: 8),
            BrandSecondaryButton(label: '完成', onPressed: onFinish),
          ] else
            Row(
              children: [
                Expanded(
                  child: BrandSecondaryButton(
                    label: '去圖鑑換人',
                    onPressed: onNewPartner,
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: BrandSecondaryButton(
                    label: '完成',
                    onPressed: onFinish,
                  ),
                ),
              ],
            ),
        ],
      ),
    );
  }
}

class _BarContainer extends StatelessWidget {
  const _BarContainer({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
        child: child,
      ),
    );
  }
}

class _SendButton extends StatelessWidget {
  const _SendButton({required this.enabled, required this.onTap});
  final bool enabled;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      key: const ValueKey('practice-send-button'),
      onTap: enabled ? onTap : null,
      child: Container(
        width: 46,
        height: 46,
        decoration: BoxDecoration(
          gradient: enabled
              ? const LinearGradient(
                  colors: [AppColors.ctaStart, AppColors.ctaEnd],
                )
              : null,
          color: enabled ? null : AppColors.brandSurface2,
          shape: BoxShape.circle,
        ),
        child: Icon(
          Icons.arrow_upward,
          color: enabled
              ? AppColors.onBackgroundPrimary
              : AppColors.onBackgroundSecondary.withValues(alpha: 0.5),
          size: 22,
        ),
      ),
    );
  }
}

// ── 最近練習：未拆解可續聊，已拆解可回顧 ─────────────────────────────
class _RecentSessionsSheet extends StatefulWidget {
  const _RecentSessionsSheet({
    required this.sessions,
    required this.dataGeneration,
    required this.onResume,
    required this.onDelete,
  });

  final List<PracticeSession> sessions;

  /// 打開清單時的練習室資料關卡世代：從這裡開的回顧頁也跟著它，之後一變就關掉（#176 主審第 1 輪 P1-3）。
  final int dataGeneration;

  /// 續聊：只交場次 id（#176 主審第 1 輪 P1-3）。
  final ValueChanged<String> onResume;
  final Future<void> Function(PracticeSession session) onDelete;

  @override
  State<_RecentSessionsSheet> createState() => _RecentSessionsSheetState();
}

class _RecentSessionsSheetState extends State<_RecentSessionsSheet> {
  late List<PracticeSession> _sessions;

  /// 批次刪除多選模式（沿用分析紀錄 sheet 的同一套互動）。
  bool _selecting = false;
  final Set<String> _selectedIds = <String>{};
  bool _isDeleting = false;

  bool get _allSelected =>
      _sessions.isNotEmpty &&
      _sessions.every((s) => _selectedIds.contains(s.id));

  @override
  void initState() {
    super.initState();
    _sessions = [...widget.sessions];
  }

  Future<void> _delete(PracticeSession session) async {
    await widget.onDelete(session);
    if (!mounted) return;
    setState(() {
      _sessions.removeWhere((s) => s.id == session.id);
    });
  }

  void _enterSelection([String? firstId]) {
    if (_sessions.isEmpty || _isDeleting) return;
    AppHaptics.light();
    setState(() {
      _selecting = true;
      if (firstId != null) _selectedIds.add(firstId);
    });
  }

  void _exitSelection() {
    setState(() {
      _selecting = false;
      _selectedIds.clear();
    });
  }

  void _toggleSelected(PracticeSession session) {
    if (_isDeleting) return;
    AppHaptics.tap();
    setState(() {
      if (!_selectedIds.add(session.id)) _selectedIds.remove(session.id);
    });
  }

  void _toggleSelectAll() {
    if (_isDeleting) return;
    AppHaptics.tap();
    setState(() {
      if (_allSelected) {
        _selectedIds.clear();
      } else {
        _selectedIds.addAll(_sessions.map((s) => s.id));
      }
    });
  }

  /// 逐場走呼叫端 onDelete（沿用單場刪的安全語義）；中途失敗停在原地，
  /// 已刪的不回滾（既成事實，跟分析紀錄批次刪同規則）。
  Future<void> _deleteSelected() async {
    if (_selectedIds.isEmpty || _isDeleting) return;
    final targets =
        _sessions.where((s) => _selectedIds.contains(s.id)).toList();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (_) => _BatchDeleteSessionsConfirmDialog(count: targets.length),
    );
    if (confirmed != true || !mounted) return;

    setState(() => _isDeleting = true);
    var deleted = 0;
    var failed = false;
    for (final session in targets) {
      try {
        await widget.onDelete(session);
      } catch (_) {
        failed = true;
        break;
      }
      deleted += 1;
      if (!mounted) return;
      setState(() {
        _sessions.removeWhere((s) => s.id == session.id);
        _selectedIds.remove(session.id);
      });
    }
    if (!mounted) return;
    setState(() {
      _isDeleting = false;
      if (!failed) {
        _selecting = false;
        _selectedIds.clear();
      }
    });
    if (failed) {
      AppHaptics.failure();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('刪除中斷：已刪 $deleted 場，其餘保留，請再試一次')),
      );
    } else {
      AppHaptics.medium();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('已刪除 $deleted 場練習')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  _selecting ? '已選 ${_selectedIds.length} 場' : '最近練習',
                  style: AppTypography.titleMedium.copyWith(
                    color: AppColors.onBackgroundPrimary,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              if (_selecting) ...[
                _SheetLinkButton(
                  key: const ValueKey('practice-session-select-all'),
                  label: _allSelected ? '取消全選' : '全選',
                  onTap: _isDeleting ? null : _toggleSelectAll,
                ),
                _SheetLinkButton(
                  key: const ValueKey('practice-session-select-cancel'),
                  label: '取消',
                  onTap: _isDeleting ? null : _exitSelection,
                ),
              ] else if (_sessions.isNotEmpty)
                _SheetLinkButton(
                  key: const ValueKey('practice-session-select'),
                  label: '選取',
                  onTap: _enterSelection,
                ),
            ],
          ),
          const SizedBox(height: 4),
          Text(
            '只保留最近 5 場，存在這支手機上。',
            style: AppTypography.caption.copyWith(
              color: AppColors.onBackgroundSecondary,
            ),
          ),
          const SizedBox(height: 16),
          if (_sessions.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 24),
              child: Center(
                child: Text(
                  '還沒有練習紀錄',
                  style: AppTypography.bodyMedium.copyWith(
                    color: AppColors.onBackgroundSecondary,
                  ),
                ),
              ),
            )
          else
            ..._sessions.map(
              (s) => _SessionRow(
                session: s,
                dataGeneration: widget.dataGeneration,
                onResume: widget.onResume,
                onDelete: _delete,
                selecting: _selecting,
                selected: _selectedIds.contains(s.id),
                onToggleSelect: () => _toggleSelected(s),
                onLongPress: !_selecting && !_isDeleting
                    ? () => _enterSelection(s.id)
                    : null,
              ),
            ),
          if (_selecting) ...[
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              height: 52,
              child: ElevatedButton(
                key: const ValueKey('practice-session-batch-delete'),
                style: ElevatedButton.styleFrom(
                  padding: const EdgeInsets.symmetric(horizontal: 24),
                  backgroundColor: Theme.of(context).colorScheme.error,
                  foregroundColor: Theme.of(context).colorScheme.onError,
                  disabledBackgroundColor: Colors.white.withValues(alpha: 0.06),
                  disabledForegroundColor: Colors.white.withValues(alpha: 0.35),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(18),
                  ),
                ),
                onPressed: _selectedIds.isEmpty || _isDeleting
                    ? null
                    : AppHaptics.onPress(() => _deleteSelected()),
                child: _isDeleting
                    ? Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          ),
                          const SizedBox(width: 10),
                          Text(
                            '刪除中…',
                            style: AppTypography.bodyLarge.copyWith(
                              fontWeight: FontWeight.w700,
                              color: Colors.white,
                            ),
                          ),
                        ],
                      )
                    : Text(
                        '刪除（${_selectedIds.length}）',
                        style: AppTypography.bodyLarge.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// sheet 標題列右側的小文字鈕（選取／全選／取消），比照分析紀錄 sheet。
class _SheetLinkButton extends StatelessWidget {
  const _SheetLinkButton({super.key, required this.label, this.onTap});

  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return TextButton(
      onPressed: onTap,
      style: TextButton.styleFrom(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        minimumSize: Size.zero,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        foregroundColor: AppColors.ctaStart,
      ),
      child: Text(
        label,
        style: AppTypography.bodyMedium.copyWith(fontWeight: FontWeight.w700),
      ),
    );
  }
}

/// 批次刪除確認框：講清楚幾場、不可復原（比照單場刪的語氣）。
class _BatchDeleteSessionsConfirmDialog extends StatelessWidget {
  const _BatchDeleteSessionsConfirmDialog({required this.count});

  final int count;

  @override
  Widget build(BuildContext context) {
    return BrandAlertDialog(
      title: Text('刪除 $count 場練習？'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('只會刪除這支手機上的練習紀錄，不會退回已扣額度。'),
          const SizedBox(height: 12),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(TablerIcons.alert_triangle,
                  size: 15, color: Theme.of(context).colorScheme.error),
              const SizedBox(width: 5),
              Text(
                '此操作不可復原',
                style: TextStyle(
                  color: Theme.of(context).colorScheme.error,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          child: const Text('取消'),
        ),
        ElevatedButton(
          key: const ValueKey('practice-session-batch-delete-confirm'),
          style: ElevatedButton.styleFrom(
            backgroundColor: Theme.of(context).colorScheme.error,
            foregroundColor: Theme.of(context).colorScheme.onError,
          ),
          onPressed: AppHaptics.onPress(() => Navigator.of(context).pop(true)),
          child: const Text('確認刪除'),
        ),
      ],
    );
  }
}

class _SessionRow extends StatelessWidget {
  const _SessionRow({
    required this.session,
    required this.dataGeneration,
    required this.onResume,
    required this.onDelete,
    this.selecting = false,
    this.selected = false,
    this.onToggleSelect,
    this.onLongPress,
  });

  final PracticeSession session;
  final int dataGeneration;
  final ValueChanged<String> onResume;
  final Future<void> Function(PracticeSession session) onDelete;
  final bool selecting;
  final bool selected;
  final VoidCallback? onToggleSelect;
  final VoidCallback? onLongPress;

  String get _preview {
    final firstUser = session.messages
        .where((m) => m.isFromMe)
        .map((m) => m.text)
        .cast<String?>()
        .firstWhere((_) => true, orElse: () => null);
    return firstUser ?? '（無內容）';
  }

  String get _dateLabel {
    final d = session.createdAt;
    String two(int n) => n.toString().padLeft(2, '0');
    return '${d.month}/${d.day} ${two(d.hour)}:${two(d.minute)}';
  }

  bool get _canResume => session.isOpen;

  String get _statusLabel {
    if (session.hasDebrief) return '已拆解';
    if (session.closed) return '已結束';
    if (session.aiReplyCount >= kMaxPracticeAiReplies) return '待拆解';
    return '可續聊';
  }

  Color get _statusColor {
    if (session.hasDebrief) return AppColors.success;
    if (session.closed) return AppColors.onBackgroundSecondary;
    if (session.aiReplyCount >= kMaxPracticeAiReplies) return AppColors.warning;
    return AppColors.info;
  }

  Future<void> _confirmDelete(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      // BrandAlertDialog 自帶白玻璃底＋深色玻璃字；之前手刻 AlertDialog 用了
      // 深色主題的近白文字，白底白字整塊反白刺眼（2026-08-18 dogfood）。
      builder: (dialogContext) => BrandAlertDialog(
        title: const Text('刪除這場練習？'),
        content: const Text('只會刪除這支手機上的練習紀錄，不會退回已扣額度。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('取消'),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: Theme.of(dialogContext).colorScheme.error,
              foregroundColor: Theme.of(dialogContext).colorScheme.onError,
            ),
            onPressed: AppHaptics.onPress(
              () => Navigator.of(dialogContext).pop(true),
            ),
            child: const Text('刪除'),
          ),
        ],
      ),
    );
    if (confirmed == true) {
      await onDelete(session);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: BrandSurfaceCard(
        elevated: false,
        padding: const EdgeInsets.all(16),
        borderColor:
            selected ? AppColors.ctaStart.withValues(alpha: 0.64) : null,
        onLongPress: onLongPress,
        onTap: selecting
            ? onToggleSelect
            : () {
                Navigator.of(context).pop();
                if (_canResume) {
                  onResume(session.id);
                  return;
                }
                Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => PracticeDataBoundRoute(
                      generation: dataGeneration,
                      child: _SessionReviewScreen(session: session),
                    ),
                  ),
                );
              },
        child: Row(
          children: [
            if (selecting) ...[
              Icon(
                selected
                    ? Icons.check_circle_rounded
                    : Icons.radio_button_unchecked,
                size: 22,
                color: selected
                    ? AppColors.ctaStart
                    : Colors.white.withValues(alpha: 0.40),
              ),
              const SizedBox(width: 10),
            ],
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _dateLabel,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    _preview,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.bodySmall.copyWith(
                      color: AppColors.onBackgroundPrimary,
                    ),
                  ),
                ],
              ),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: _statusColor.withValues(alpha: 0.18),
                borderRadius: BorderRadius.circular(6),
              ),
              child: Text(
                _statusLabel,
                style: AppTypography.caption.copyWith(
                  color: _statusColor,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            if (!selecting) ...[
              const SizedBox(width: 4),
              IconButton(
                key: ValueKey('delete-practice-${session.id}'),
                tooltip: '刪除練習',
                icon: const Icon(Icons.delete_outline, size: 18),
                color: AppColors.onBackgroundSecondary,
                onPressed: () => _confirmDelete(context),
              ),
              const Icon(
                Icons.chevron_right,
                color: AppColors.onBackgroundSecondary,
                size: 20,
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// 單場 read-only 回顧（逐字稿 + 拆解卡）。
class _SessionReviewScreen extends StatelessWidget {
  const _SessionReviewScreen({required this.session});
  final PracticeSession session;

  @override
  Widget build(BuildContext context) {
    return BrandScaffold(
      title: '練習回顧',
      body: _PracticeChatWorkspaceFrame(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 18),
          children: [
            for (var i = 0; i < session.messages.length; i++)
              if (_isReadReceipt(session.messages[i]))
                // 上一則是玩家泡泡時已讀疊在它的時間上方（LINE 排法），這裡不畫。
                if (i == 0 || !session.messages[i - 1].isFromMe)
                  const _ReadReceipt()
                else
                  const SizedBox.shrink()
              else if (_isBlockedLine(session.messages[i]))
                const _BlockedLine()
              else
                _Bubble(
                  message: session.messages[i],
                  girl: girlProfileById(session.profileId),
                  readReceipt: _playerBubbleRead(session.messages, i),
                  grouped: i > 0 &&
                      session.messages[i - 1].isFromMe ==
                          session.messages[i].isFromMe,
                ),
            if (session.hasRestorableDebrief) ...[
              const SizedBox(height: 12),
              PracticeDebriefCard(
                summary: session.debriefSummary ?? '',
                strengths: session.debriefStrengths,
                watchouts: session.debriefWatchouts,
                suggestedLine: session.debriefSuggestedLine ?? '',
                vibe: session.debriefVibe ?? '中性',
                dateChance: session.debriefDateChance,
                dateChanceReason: session.debriefDateChanceReason,
                nextInviteMove: session.debriefNextInviteMove,
                gameBreakdownPhaseReached: session.debriefGamePhaseReached,
                gameBreakdownMissedVariable: session.debriefGameMissedVariable,
                gameBreakdownFailureState: session.debriefGameFailureState,
                gameBreakdownNextFirstLine: session.debriefGameNextFirstLine,
                gameBreakdownInviteDirection:
                    session.debriefGameInviteDirection,
              ),
            ] else if (session.hasDebrief) ...[
              const SizedBox(height: 12),
              const _RetiredDebriefNotice(),
            ],
          ],
        ),
      ),
    );
  }
}

class _RetiredDebriefNotice extends StatelessWidget {
  const _RetiredDebriefNotice();

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const ValueKey('practice-retired-debrief-notice'),
      width: double.infinity,
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.brandSurface2.withValues(alpha: 0.58),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppColors.warning.withValues(alpha: 0.4)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Icon(
            Icons.info_outline,
            size: 19,
            color: AppColors.warning,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              '舊版拆解已停用，請開始新一場取得新版。',
              style: AppTypography.bodySmall.copyWith(
                color: AppColors.onBackgroundPrimary,
                height: 1.45,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
