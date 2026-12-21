// lib/features/partner/presentation/widgets/home_analyze_entry.dart
//
// 首頁 v1.1「分析聊天」入口（規格 §5A）：首頁按鈕與起步任務面板共用。
//
// - 沒有對象：直接開「跟誰聊天？」新對象表單。已有對象：先選人或「新的對象」，
//   不自動選第一張、不靠同名合併；選到既有對象就沿用那張卡。
// - 暱稱是唯一必填；去掉前後空白是空字串時兩個輸入方式都停用。
// - 「選聊天截圖」選到能用的圖之後才建卡＋建空片段，再把截圖帶進分析頁；取消
//   相簿、圖不合格、建卡失敗都留在面板，草稿不動。這一次建好卡、對話卻沒建成：
//   收面板、帶到她的對象頁並提示（卡留著，不刪）。既有對象建對話失敗留在面板重試。
// - 選圖與建立期間面板鎖住：×、返回、點外面、下滑、系統返回都關不掉；換頁前確認
//   面板還在最上層，不會多退一頁或把別的頁換掉。
// - 「手動輸入」直接開文字頁，草稿跟著帶過去；按「建立對話」才建卡。從文字頁
//   返回時，同一份草稿放回面板。
// - 防連點：選圖／建立期間兩個按鈕都停用。失敗重試沿用草稿上的同一個對象 ID。
// - 辨識、內容核對、同意與額度確認都在分析頁照舊進行；開面板、選圖不扣額度。
// - 草稿記下開面板的帳號；面板開著時換了帳號或登出就默默關掉，送出前、每一次
//   等待回來之後也核對（[homeDraftStillOwned]），換了就不寫、不換頁、不提示。
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/services/screenshot_batch_picker.dart';
import '../../../../shared/widgets/brand/brand_feedback_snack_bar.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../../conversation/data/providers/conversation_providers.dart';
import '../../../conversation/data/providers/conversation_write_controller.dart';
import '../../../conversation/data/repositories/conversation_repository.dart';
import '../../../conversation/domain/entities/session_context.dart';
import '../../domain/entities/partner.dart';
import '../../domain/services/partner_memory_tag_catalog.dart';
import '../providers/home_analyze_flow.dart';
import '../providers/partner_providers.dart';
import 'home_action_button.dart';
import 'home_sheet_frame.dart';
import 'partner_memory_chip_picker.dart';

/// 從首頁（或起步任務面板）開「分析聊天」。
Future<void> openHomeAnalyzeEntry(BuildContext context) async {
  final router = GoRouter.of(context);
  final container = ProviderScope.containerOf(context, listen: false);
  // 換了帳號或登出：默默停下，不開文字頁、也不把面板放回來。
  bool stillOwned(HomeAnalyzeDraft draft) {
    try {
      return homeDraftOwnedBy(
        draft,
        homeAnalyzeCurrentOwner(container.read(authConversationScopeProvider)),
      );
    } catch (_) {
      return false;
    }
  }

  HomeAnalyzeDraft? resume;
  while (true) {
    if (!context.mounted) return;
    final manual = await showHomeSheet<HomeAnalyzeDraft>(
      context: context,
      builder: (_) => HomeAnalyzeSheet(resumeDraft: resume),
    );
    if (manual == null || !context.mounted || !stillOwned(manual)) return;
    // 手動輸入：直接開文字頁，草稿跟著帶過去。完成時文字頁把自己換成她的對象頁
    // （go_router 不會完成被換掉那頁的 future，這段等待跟著被回收）；按返回就把
    // 同一份草稿放回面板。
    await router.push<void>(homeManualEntryLocation(manual), extra: manual);
    if (manual.completed || !context.mounted || !stillOwned(manual)) return;
    await _waitUntilRouteOnTop(context);
    if (!context.mounted) return;
    final savedPartnerId = manual.partnerId;
    if (!manual.forExistingPartner &&
        manual.partnerSaved &&
        savedPartnerId != null) {
      // 這一次已經建好她的卡，卻沒走到分析頁就離開了文字頁。文字頁的返回會自己
      // 換成對象頁；這裡接住其他繞過那頁返回鍵、直接 pop 掉的離開方式：帶到她的
      // 對象頁，不把草稿放回面板。（網頁版的瀏覽器返回由 go_router 直接換掉整個
      // 堆疊，這段等待不會回來。）
      manual.completed = true;
      unawaited(router.push<void>('/partner/$savedPartnerId'));
      return;
    }
    resume = manual;
  }
}

/// 等文字頁的返回轉場跑完再放回面板，免得面板疊在還在滑出的頁面上。
Future<void> _waitUntilRouteOnTop(BuildContext context) async {
  final secondary = ModalRoute.of(context)?.secondaryAnimation;
  if (secondary == null || secondary.isDismissed) return;
  final done = Completer<void>();
  void onStatus(AnimationStatus status) {
    if (status.isDismissed && !done.isCompleted) done.complete();
  }

  secondary.addStatusListener(onStatus);
  try {
    await done.future.timeout(const Duration(seconds: 1), onTimeout: () {});
  } finally {
    secondary.removeStatusListener(onStatus);
  }
}

enum _Step { choose, form, context, about }

/// 「跟誰聊天？」面板。
class HomeAnalyzeSheet extends ConsumerStatefulWidget {
  const HomeAnalyzeSheet({super.key, this.resumeDraft});

  /// 從文字頁返回時放回來的草稿；null＝全新開始。
  final HomeAnalyzeDraft? resumeDraft;

  static const closeKey = Key('home_analyze_close');
  static const newPartnerKey = Key('home_analyze_new_partner');
  static const nameFieldKey = Key('home_analyze_name');
  static const nameHelperKey = Key('home_analyze_name_helper');
  static const contextRowKey = Key('home_analyze_context');
  static const screenshotKey = Key('home_analyze_screenshot');
  static const manualKey = Key('home_analyze_manual');
  static const noticeKey = Key('home_analyze_notice');
  static const aboutRowKey = Key('home_analyze_about');
  static const contextDoneKey = Key('home_analyze_context_done');
  static const aboutDoneKey = Key('home_analyze_about_done');

  static Key partnerKey(String partnerId) =>
      Key('home_analyze_partner_$partnerId');

  static Key optionKey(String label) => Key('home_analyze_option_$label');

  @override
  ConsumerState<HomeAnalyzeSheet> createState() => _HomeAnalyzeSheetState();
}

class _HomeAnalyzeSheetState extends ConsumerState<HomeAnalyzeSheet> {
  late _Step _step;

  /// 新對象的草稿：去看既有對象再回來也還在。
  late HomeAnalyzeDraft _newDraft;

  /// 選了既有對象時的草稿（沿用那張卡）。
  HomeAnalyzeDraft? _existingDraft;

  late final TextEditingController _name;
  final FocusNode _nameFocus = FocusNode();
  late final bool _canChoosePartner;
  bool _busy = false;

  /// 已經決定默默關面板（換了帳號）：之後什麼都不做。
  bool _closing = false;
  String? _notice;

  HomeAnalyzeDraft get _draft => _existingDraft ?? _newDraft;

  bool get _canSubmit => !_busy && _draft.hasName;

  @override
  void initState() {
    super.initState();
    final resume = widget.resumeDraft;
    _canChoosePartner = ref.read(partnerListProvider).isNotEmpty;
    if (resume != null && resume.forExistingPartner) {
      _newDraft = HomeAnalyzeDraft();
      _existingDraft = resume;
      _step = _Step.form;
    } else {
      _newDraft = resume ?? HomeAnalyzeDraft();
      _step = resume == null && _canChoosePartner ? _Step.choose : _Step.form;
    }
    // 開面板的帳號就是這份草稿的帳號；登入狀態還在載入時，第一次知道是誰再記。
    _newDraft.ownerUserId ??=
        _existingDraft?.ownerUserId ?? homeAnalyzeSignedInOwner(ref);
    _name = TextEditingController(text: _newDraft.name)
      ..addListener(_onNameChanged);
    // 開啟時聚焦暱稱（還是空的才叫鍵盤；放回面板時不擋住按鈕）。
    if (_step == _Step.form && _existingDraft == null && !_newDraft.hasName) {
      _focusNameAfterFrame();
    }
  }

  @override
  void dispose() {
    _name
      ..removeListener(_onNameChanged)
      ..dispose();
    _nameFocus.dispose();
    super.dispose();
  }

  void _onNameChanged() {
    if (_newDraft.name == _name.text) return;
    setState(() {
      _newDraft.name = _name.text;
      _notice = null;
    });
  }

  void _focusNameAfterFrame() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _nameFocus.requestFocus();
    });
  }

  void _goTo(_Step step) {
    if (_busy) return;
    setState(() {
      _step = step;
      _notice = null;
    });
    if (step == _Step.form && _existingDraft == null && !_newDraft.hasName) {
      _focusNameAfterFrame();
    } else {
      _nameFocus.unfocus();
    }
  }

  void _chooseNewPartner() {
    _existingDraft = null;
    _goTo(_Step.form);
  }

  void _chooseExistingPartner(Partner partner) {
    if (_busy || _closing) return;
    // 名單是開面板那個帳號的：現在登入的還是他、這張卡也是他的才沿用。
    final current = homeAnalyzeSignedInOwner(ref);
    final owner = _newDraft.ownerUserId ??= current;
    if (owner == null ||
        owner != current ||
        homeAnalyzeOwnerId(partner.ownerUserId) != owner) {
      _closeSilently();
      return;
    }
    _existingDraft = HomeAnalyzeDraft.existing(partner);
    _goTo(_Step.form);
  }

  void _backToChooser() {
    _existingDraft = null;
    _goTo(_Step.choose);
  }

  /// 面板開著時登入狀態變了：還不知道是誰就記下來；換了帳號或登出就默默關面板。
  void _onSignedInOwnerChanged() {
    if (_closing || !mounted) return;
    final current = homeAnalyzeSignedInOwner(ref);
    final owner = _newDraft.ownerUserId;
    if (owner == null) {
      _newDraft.ownerUserId = current;
      return;
    }
    if (current != owner) _closeSilently();
  }

  /// 換了帳號：不寫、不換頁、不提示，直接收面板（同 #246）。
  ///
  /// 登入狀態可能在別的元件 build 期間更新，所以收面板排到下一個 microtask。
  void _closeSilently() {
    if (_closing || !mounted) return;
    _closing = true;
    _nameFocus.unfocus();
    scheduleMicrotask(() {
      if (!mounted) return;
      final route = ModalRoute.of(context);
      if (route == null || !route.isActive) return;
      final navigator = Navigator.of(context);
      if (route.isCurrent) {
        navigator.pop();
      } else {
        navigator.removeRoute(route);
      }
    });
  }

  /// 送出前：記下或核對草稿的帳號。還不知道是誰就提示登入；換了帳號就默默收面板。
  bool _claimOwner(HomeAnalyzeDraft draft) {
    try {
      if (claimHomeDraftOwner(ref, draft)) return true;
      _closeSilently();
    } on HomeAnalyzeNotSignedIn {
      setState(() => _notice = '請先登入再建立對象');
    }
    return false;
  }

  /// 等待回來之後：面板還在、登入的還是草稿的帳號。換了就默默收面板。
  bool _stillOwnedAfterWait(HomeAnalyzeDraft draft) {
    if (!mounted || _closing) return false;
    if (homeDraftStillOwned(ref, draft)) return true;
    _closeSilently();
    return false;
  }

  /// 選聊天截圖：選到能用的圖 → 建卡（只建一次）→ 建空片段 → 收面板 →
  /// 首頁 → 她的對象頁 → 分析頁（截圖已放進選圖確認區）。
  Future<void> _pickScreenshots() async {
    if (!_canSubmit || _closing) return;
    final draft = _draft;
    if (!_claimOwner(draft)) return;
    // 換頁前要確認面板還在最上層：route 在等待之前先抓好。
    final route = ModalRoute.of(context);
    final router = GoRouter.of(context);
    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.maybeOf(context);
    _nameFocus.unfocus();
    setState(() {
      _busy = true;
      _notice = null;
    });
    String? failure;
    var navigated = false;
    try {
      final result = await ref.read(homeScreenshotPickerProvider)();
      if (!_stillOwnedAfterWait(draft)) return;
      switch (result) {
        case ScreenshotBatchCancelled():
          // 取消相簿：什麼都不建，草稿留著。
          return;
        case ScreenshotBatchRejected(:final message):
          failure = message;
          return;
        case ScreenshotBatchPicked(:final batch, :final warning):
          final String partnerId;
          try {
            partnerId = await ensureDraftPartner(ref, draft);
          } on HomeAnalyzeOwnerChanged {
            _closeSilently();
            return;
          } on HomeAnalyzeNotSignedIn {
            failure = '請先登入再建立對象';
            return;
          } catch (_) {
            if (!_stillOwnedAfterWait(draft)) return;
            failure = '建立對象失敗，請再試一次';
            return;
          }
          if (!_stillOwnedAfterWait(draft)) return;
          final String conversationId;
          try {
            // 核對到寫入之間不 await：登入的還是他、這張卡也是他的。儲存庫在
            // 寫入當下再核對一次帳號（expectedOwnerUserId）。
            ensureHomeDraftAttachable(ref, draft, partnerId);
            final conversation = await ref
                .read(conversationWriteControllerProvider.notifier)
                .create(
                  name: '新對話',
                  messages: [],
                  partnerId: partnerId,
                  expectedOwnerUserId: draft.ownerUserId,
                );
            conversationId = conversation.id;
          } on HomeAnalyzeOwnerChanged {
            _closeSilently();
            return;
          } on ConversationOwnerChangedException {
            _closeSilently();
            return;
          } catch (_) {
            if (!_stillOwnedAfterWait(draft)) return;
            failure = '建立對話失敗，請再試一次';
            // 這一次建好的卡：帶到她的對象頁並提示，不留一張看不到的卡。
            if (!draft.forExistingPartner &&
                draft.partnerSaved &&
                _isTopRoute(route)) {
              draft.completed = true;
              navigated = true;
              navigator.pop();
              router.push<void>('/partner/$partnerId');
              messenger?.showSnackBar(
                buildBrandFeedbackSnackBar(
                  title: failure,
                  icon: Icons.error_outline_rounded,
                  accentColor: AppColors.error,
                ),
              );
            }
            return;
          }
          if (!_stillOwnedAfterWait(draft)) return;
          // 面板已經不在最上層（被別的頁蓋住）：不換頁，免得退錯頁或換掉別的頁。
          if (!_isTopRoute(route)) return;
          draft.completed = true;
          navigated = true;
          // 先收面板，再開目的頁。收起動畫期間按鈕維持停用。
          navigator.pop();
          showDraftConversation(
            router,
            partnerId: partnerId,
            conversationId: conversationId,
            screenshots: batch,
          );
          if (warning != null) {
            messenger?.showSnackBar(
              buildBrandFeedbackSnackBar(
                title: warning,
                icon: Icons.info_outline_rounded,
              ),
            );
          }
      }
    } finally {
      if (mounted && !navigated && !_closing) {
        setState(() {
          _busy = false;
          _notice = failure;
        });
      }
    }
  }

  /// 面板還開著、在最上層（沒被關掉、也沒被別的頁蓋住）。
  bool _isTopRoute(ModalRoute<Object?>? route) =>
      mounted && route != null && route.isCurrent;

  /// 手動輸入：收面板，由 [openHomeAnalyzeEntry] 帶著草稿開文字頁。
  void _openManualInput() {
    if (!_canSubmit || _closing) return;
    final draft = _draft;
    if (!_claimOwner(draft)) return;
    _nameFocus.unfocus();
    Navigator.of(context).pop(draft);
  }

  @override
  Widget build(BuildContext context) {
    // 面板開著就持有登入狀態（同 AddPartnerScreen）：建卡時讀得到 ownerUserId，
    // 不會剛好碰上 provider 第一次建立的 loading。換了帳號就默默收面板。
    ref.listen<AsyncValue<String?>>(
      authConversationScopeProvider,
      (_, __) => _onSignedInOwnerChanged(),
    );
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    final (String title, VoidCallback? onBack, Widget body) = switch (_step) {
      _Step.choose => ('跟誰聊天？', null, _buildChooser()),
      _Step.form => _existingDraft != null
          ? ('跟誰聊天？', _backToChooser, _buildForm())
          : (
              '跟誰聊天？',
              _canChoosePartner ? () => _goTo(_Step.choose) : null,
              _buildForm(),
            ),
      _Step.context => ('預設情境', () => _goTo(_Step.form), _buildContext()),
      _Step.about => ('關於她（選填）', () => _goTo(_Step.context), _buildAbout()),
    };
    final stepKey = '${_step.name}-${_existingDraft?.partnerId ?? 'new'}';
    // 減少動態效果時直接換層：AnimatedSize 不吃零長度動畫。
    final Widget content = reduceMotion
        ? KeyedSubtree(key: ValueKey(stepKey), child: body)
        : AnimatedSize(
            duration: AppMotion.state,
            curve: AppMotion.easeOut,
            alignment: Alignment.topCenter,
            // 只淡入新的一層，不交叉淡出：同一個暱稱欄不會同時掛在兩個地方。
            child: TweenAnimationBuilder<double>(
              key: ValueKey(stepKey),
              tween: Tween(begin: 0, end: 1),
              duration: AppMotion.enter,
              builder: (context, value, child) =>
                  Opacity(opacity: value, child: child),
              child: body,
            ),
          );
    return HomeSheetFrame(
      title: title,
      onBack: onBack,
      closeKey: HomeAnalyzeSheet.closeKey,
      // 選圖、建立期間關不掉：只有流程自己收面板。
      locked: _busy,
      child: content,
    );
  }

  Widget _buildChooser() {
    final partners = ref.watch(partnerListProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _GroupBox(
          children: [
            _ChoiceRow(
              key: HomeAnalyzeSheet.newPartnerKey,
              leading: const _CircleBadge(
                color: AppColors.ctaStart,
                child:
                    Icon(Icons.add_rounded, size: 22, color: AppColors.onCta),
              ),
              title: '新的對象',
              subtitle: '還沒建立過的人',
              onTap: _chooseNewPartner,
            ),
          ],
        ),
        const SizedBox(height: 16),
        Semantics(
          header: true,
          child: Text(
            '我的對象',
            style: AppTypography.bodyMedium.copyWith(
              fontSize: 14,
              fontWeight: FontWeight.w700,
              color: AppColors.onBackgroundSecondary,
            ),
          ),
        ),
        const SizedBox(height: 8),
        _GroupBox(
          children: [
            for (final partner in partners)
              _ChoiceRow(
                key: HomeAnalyzeSheet.partnerKey(partner.id),
                leading: _CircleBadge(
                  color: Colors.white.withValues(alpha: 0.10),
                  child: Text(
                    partner.name.trim().isEmpty
                        ? '?'
                        : partner.name.trim().characters.first,
                    style: AppTypography.titleMedium.copyWith(
                      fontSize: 16,
                      fontWeight: FontWeight.w800,
                      color: AppColors.onBackgroundPrimary,
                    ),
                  ),
                ),
                title: partner.name,
                subtitle: HomeAnalyzeDraft.existing(partner).contextSummary,
                onTap: () => _chooseExistingPartner(partner),
              ),
          ],
        ),
      ],
    );
  }

  Widget _buildForm() {
    final existing = _existingDraft;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (existing != null)
          _ExistingPartnerCard(draft: existing)
        else ...[
          Text(
            '對方的暱稱',
            style: AppTypography.bodyMedium.copyWith(
              fontSize: 14,
              fontWeight: FontWeight.w700,
              color: AppColors.onBackgroundSecondary,
            ),
          ),
          const SizedBox(height: 8),
          ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 52),
            child: TextField(
              key: HomeAnalyzeSheet.nameFieldKey,
              controller: _name,
              focusNode: _nameFocus,
              // 已經建好卡（上次建片段失敗）：名字以卡上為準，不再改。
              readOnly: _newDraft.partnerSaved,
              enabled: !_busy,
              maxLength: 40,
              cursorColor: AppColors.ctaStart,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _nameFocus.unfocus(),
              style: AppTypography.bodyLarge.copyWith(
                fontSize: 17,
                height: 1.3,
                color: AppColors.onBackgroundPrimary,
              ),
              decoration: brandInputDecoration(hintText: '例如，小晴').copyWith(
                counterText: '',
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 16,
                  vertical: 15,
                ),
                hintStyle: AppTypography.bodyLarge.copyWith(
                  fontSize: 17,
                  height: 1.3,
                  color: Colors.white.withValues(alpha: 0.40),
                ),
              ),
            ),
          ),
          const SizedBox(height: 6),
          // 位置先留著，填了暱稱才淡入：版面不跳。
          AnimatedOpacity(
            opacity: _newDraft.hasName ? 1 : 0,
            duration: MediaQuery.disableAnimationsOf(context)
                ? Duration.zero
                : AppMotion.enter,
            child: ExcludeSemantics(
              excluding: !_newDraft.hasName,
              child: Text(
                '同一個人的聊天會放在一起。',
                key: HomeAnalyzeSheet.nameHelperKey,
                style: AppTypography.bodyMedium.copyWith(
                  fontSize: 14,
                  color: AppColors.onBackgroundSecondary,
                ),
              ),
            ),
          ),
          const SizedBox(height: 12),
          _ContextRow(
            draft: _newDraft,
            onTap: _busy ? null : () => _goTo(_Step.context),
          ),
        ],
        const SizedBox(height: 16),
        if (_notice != null) ...[
          _Notice(message: _notice!),
          const SizedBox(height: 12),
        ],
        HomeActionButton(
          key: HomeAnalyzeSheet.screenshotKey,
          label: '選聊天截圖',
          icon: Icons.photo_library_outlined,
          height: 56,
          fontSize: 17,
          isLoading: _busy,
          onPressed: _canSubmit ? _pickScreenshots : null,
        ),
        const SizedBox(height: 8),
        HomeActionButton(
          key: HomeAnalyzeSheet.manualKey,
          label: '手動輸入',
          icon: Icons.edit_note_rounded,
          height: 48,
          fontSize: 16,
          emphasized: false,
          onPressed: _canSubmit ? _openManualInput : null,
        ),
      ],
    );
  }

  Widget _buildContext() {
    final draft = _newDraft;
    final note = PartnerMemoryTagCatalog.compactSummary(draft.memoryTags);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _OptionGroup<MeetingContext>(
          title: '認識情境',
          options: MeetingContext.visibleAnalysisOptions,
          selected: draft.meetingContext,
          labelOf: (value) => value.displayLabel,
          onSelected: (value) => setState(() => draft.meetingContext = value),
        ),
        const SizedBox(height: 16),
        _OptionGroup<AcquaintanceDuration>(
          title: '認識多久',
          options: AcquaintanceDuration.values,
          selected: draft.duration,
          labelOf: (value) => value.displayLabel,
          onSelected: (value) => setState(() => draft.duration = value),
        ),
        const SizedBox(height: 16),
        _OptionGroup<UserGoal>(
          title: '目前目標',
          options: UserGoal.values,
          selected: draft.goal,
          labelOf: (value) => value.displayLabel,
          onSelected: (value) => setState(() => draft.goal = value),
        ),
        const SizedBox(height: 16),
        _GroupBox(
          children: [
            _ChoiceRow(
              key: HomeAnalyzeSheet.aboutRowKey,
              title: '關於她',
              subtitle: note.isEmpty ? '選填' : note,
              onTap: () => _goTo(_Step.about),
            ),
          ],
        ),
        const SizedBox(height: 16),
        HomeActionButton(
          key: HomeAnalyzeSheet.contextDoneKey,
          label: '完成',
          height: 48,
          fontSize: 16,
          onPressed: () => _goTo(_Step.form),
        ),
      ],
    );
  }

  Widget _buildAbout() {
    final draft = _newDraft;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        PartnerMemoryChipPicker(
          selected: draft.memoryTags,
          onChanged: (value) => setState(() => draft.memoryTags = value),
        ),
        const SizedBox(height: 16),
        HomeActionButton(
          key: HomeAnalyzeSheet.aboutDoneKey,
          label: '完成',
          height: 48,
          fontSize: 16,
          onPressed: () => _goTo(_Step.context),
        ),
      ],
    );
  }
}

/// 「預設情境」列（76pt）：點整列調整三項設定並選填「關於她」。
class _ContextRow extends StatelessWidget {
  const _ContextRow({required this.draft, required this.onTap});

  final HomeAnalyzeDraft draft;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final note = PartnerMemoryTagCatalog.compactSummary(draft.memoryTags);
    return MergeSemantics(
      child: Semantics(
        button: true,
        hint: '調整',
        child: Material(
          color: Colors.white.withValues(alpha: 0.06),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(18),
            side: BorderSide(color: Colors.white.withValues(alpha: 0.10)),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            key: HomeAnalyzeSheet.contextRowKey,
            onTap: AppHaptics.onPress(onTap),
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 76),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            '預設情境',
                            style: AppTypography.bodyMedium.copyWith(
                              fontSize: 14,
                              color: AppColors.onBackgroundSecondary,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            draft.contextSummary,
                            style: AppTypography.titleMedium.copyWith(
                              fontSize: 16,
                              fontWeight: FontWeight.w700,
                              color: AppColors.onBackgroundPrimary,
                            ),
                          ),
                          if (note.isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Text(
                              '關於她：$note',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: AppTypography.bodyMedium.copyWith(
                                fontSize: 14,
                                color: AppColors.onBackgroundSecondary,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                    const SizedBox(width: 12),
                    ExcludeSemantics(
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            '調整',
                            style: AppTypography.titleMedium.copyWith(
                              fontWeight: FontWeight.w700,
                              color: AppColors.ctaStart,
                            ),
                          ),
                          const Icon(
                            Icons.chevron_right_rounded,
                            size: 20,
                            color: AppColors.ctaStart,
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
      ),
    );
  }
}

/// 選了既有對象：顯示她的名字與卡上的情境（沿用，不在這裡改）。
class _ExistingPartnerCard extends StatelessWidget {
  const _ExistingPartnerCard({required this.draft});

  final HomeAnalyzeDraft draft;

  @override
  Widget build(BuildContext context) {
    return MergeSemantics(
      child: Container(
        constraints: const BoxConstraints(minHeight: 76),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        decoration: BoxDecoration(
          color: Colors.white.withValues(alpha: 0.06),
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: Colors.white.withValues(alpha: 0.10)),
        ),
        child: Row(
          children: [
            _CircleBadge(
              color: Colors.white.withValues(alpha: 0.10),
              child: Text(
                draft.trimmedName.isEmpty
                    ? '?'
                    : draft.trimmedName.characters.first,
                style: AppTypography.titleMedium.copyWith(
                  fontSize: 16,
                  fontWeight: FontWeight.w800,
                  color: AppColors.onBackgroundPrimary,
                ),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    draft.trimmedName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.titleMedium.copyWith(
                      fontSize: 17,
                      fontWeight: FontWeight.w700,
                      color: AppColors.onBackgroundPrimary,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    draft.contextSummary,
                    style: AppTypography.bodyMedium.copyWith(
                      fontSize: 14,
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// 一組低對比底的列，列與列之間 hairline。
class _GroupBox extends StatelessWidget {
  const _GroupBox({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white.withValues(alpha: 0.05),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(22),
        side: BorderSide(color: Colors.white.withValues(alpha: 0.08)),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        children: [
          for (var i = 0; i < children.length; i++) ...[
            if (i > 0)
              Divider(
                height: 1,
                thickness: 1,
                indent: 16,
                endIndent: 16,
                color: Colors.white.withValues(alpha: 0.08),
              ),
            children[i],
          ],
        ],
      ),
    );
  }
}

class _ChoiceRow extends StatelessWidget {
  const _ChoiceRow({
    super.key,
    required this.title,
    required this.onTap,
    this.subtitle,
    this.leading,
  });

  final String title;
  final String? subtitle;
  final Widget? leading;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return MergeSemantics(
      child: Semantics(
        button: true,
        child: InkWell(
          onTap: AppHaptics.onPress(onTap),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 64),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 10, 12, 10),
              child: Row(
                children: [
                  if (leading != null) ...[
                    ExcludeSemantics(child: leading!),
                    const SizedBox(width: 12),
                  ],
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: AppTypography.titleMedium.copyWith(
                            fontSize: 16,
                            fontWeight: FontWeight.w600,
                            color: AppColors.onBackgroundPrimary,
                          ),
                        ),
                        if (subtitle != null) ...[
                          const SizedBox(height: 2),
                          Text(
                            subtitle!,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: AppTypography.bodyMedium.copyWith(
                              fontSize: 14,
                              color: AppColors.onBackgroundSecondary,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  ExcludeSemantics(
                    child: Icon(
                      Icons.chevron_right_rounded,
                      size: 22,
                      color: Colors.white.withValues(alpha: 0.55),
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

class _CircleBadge extends StatelessWidget {
  const _CircleBadge({required this.color, required this.child});

  final Color color;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 40,
      height: 40,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: color, shape: BoxShape.circle),
      child: child,
    );
  }
}

/// 一組單選膠囊（認識情境／認識多久／目前目標）。
class _OptionGroup<T> extends StatelessWidget {
  const _OptionGroup({
    required this.title,
    required this.options,
    required this.selected,
    required this.labelOf,
    required this.onSelected,
  });

  final String title;
  final List<T> options;
  final T selected;
  final String Function(T) labelOf;
  final ValueChanged<T> onSelected;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Semantics(
          header: true,
          child: Text(
            title,
            style: AppTypography.bodyMedium.copyWith(
              fontSize: 14,
              fontWeight: FontWeight.w700,
              color: AppColors.onBackgroundSecondary,
            ),
          ),
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final option in options)
              _OptionPill(
                key: HomeAnalyzeSheet.optionKey(labelOf(option)),
                label: labelOf(option),
                selected: option == selected,
                onTap: () => onSelected(option),
              ),
          ],
        ),
      ],
    );
  }
}

class _OptionPill extends StatelessWidget {
  const _OptionPill({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: selected,
      inMutuallyExclusiveGroup: true,
      label: label,
      excludeSemantics: true,
      onTap: onTap,
      child: Material(
        color: selected
            ? AppColors.ctaStart.withValues(alpha: 0.16)
            : Colors.white.withValues(alpha: 0.06),
        shape: StadiumBorder(
          side: BorderSide(
            color: selected
                ? AppColors.ctaStart.withValues(alpha: 0.70)
                : Colors.white.withValues(alpha: 0.12),
          ),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: AppHaptics.onPress(onTap),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 44, minWidth: 44),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              child: Text(
                label,
                textAlign: TextAlign.center,
                style: AppTypography.titleMedium.copyWith(
                  fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                  color: selected
                      ? AppColors.onBackgroundPrimary
                      : AppColors.onBackgroundSecondary,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 面板內的提示（選圖不合格、建立失敗）：面板開著時 SnackBar 會被蓋住，所以
/// 直接寫在按鈕上方。
class _Notice extends StatelessWidget {
  const _Notice({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      child: Row(
        key: HomeAnalyzeSheet.noticeKey,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Padding(
            padding: EdgeInsets.only(top: 1),
            child: Icon(
              Icons.info_outline_rounded,
              size: 18,
              color: AppColors.ctaStart,
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: AppTypography.bodyMedium.copyWith(
                fontSize: 14,
                color: AppColors.onBackgroundPrimary,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
