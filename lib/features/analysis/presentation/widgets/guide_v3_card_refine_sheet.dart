// lib/features/analysis/presentation/widgets/guide_v3_card_refine_sheet.dart
//
// 任務卡「再調一下」面板（#128 規格 3.1–3.5）。跟一般回覆的「再調一下」（reply_refine_sheet.dart）分開：任務卡不扣
// 則數、每張卡最多 3 次、快捷指令依選中那一版的有效任務和長相決定，只有選中、展開的那一版有「用這一版」「再來一版」，
// 沒有底部固定的按鈕和上方的預覽卡。
//
// 面板不自己打網路：送出、查回、放棄都經 [GuideV3CardRefineSheetActions]，由 analysis_screen 接到任務卡的協調器
// （同卡排隊、先記再給、待確認都在那一條路上）。

import 'dart:async';

import 'package:flutter/material.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';
import '../../../../shared/widgets/brand/brand_kit.dart';
import '../../application/guide_v3_card_refine_coordinator.dart';
import '../../application/guide_v3_refine_session.dart';
import '../../application/ports/reply_refine_draft_port.dart';
import '../../domain/entities/guide_v3_refine.dart';
import '../../domain/entities/guide_v3_refine_record.dart';
import '../../domain/entities/guide_v3_result.dart';
import 'reply_refine_sheet.dart' show kMaxRefineInstructionLength;

/// 按「用這一版」帶走的東西。
class GuideV3CardRefineAdoption {
  const GuideV3CardRefineAdoption({
    required this.text,
    required this.requestId,
    required this.effectiveTask,
  });

  /// 一則一行。
  final String text;

  /// 產生這一版的 requestId（從草稿還原的版本是草稿記的那一個）。
  final String? requestId;

  /// 這一版的有效任務：寫進這張卡的紀錄（之後重開面板、從草稿還原都照它）。
  final String effectiveTask;
}

/// 面板要做的事都經這裡（協調器在 analysis_screen 那一條路上）。
class GuideV3CardRefineSheetActions {
  const GuideV3CardRefineSheetActions({
    required this.refine,
    required this.resume,
    required this.abandon,
    required this.reloadCard,
    required this.reloadDraft,
  });

  /// 新的一次（快捷指令、自己打字、再來一版）。
  final Future<GuideV3CardRefineOutcome> Function(
    GuideV3RefineOperation operation,
  ) refine;

  /// 查回上一次的結果（同一個 requestId、同一份操作）。
  final Future<GuideV3CardRefineOutcome> Function() resume;

  /// 放棄，重新調。
  final Future<void> Function(String requestId) abandon;

  final Future<GuideV3CardRefineCardState> Function() reloadCard;
  final Future<ReplyRefineDraftSnapshot?> Function() reloadDraft;
}

Future<GuideV3CardRefineAdoption?> showGuideV3CardRefineSheet(
  BuildContext context, {
  required String originalText,
  required GuideV3RefineSpec spec,
  required String cardKey,
  required String ownerUserId,
  required GuideV3RefineSession session,
  required GuideV3CardRefineCardState initialCard,
  required GuideV3CardRefineSheetActions actions,
  ReplyRefineDraftSnapshot? restored,
  bool tooLong = false,
  Stream<String?>? accountChanges,
}) {
  return showAppSheet<GuideV3CardRefineAdoption>(
    context: context,
    backgroundColor: Colors.transparent,
    isScrollControlled: true,
    builder: (_) => GuideV3CardRefineSheet(
      originalText: originalText,
      spec: spec,
      cardKey: cardKey,
      ownerUserId: ownerUserId,
      session: session,
      initialCard: initialCard,
      actions: actions,
      restored: restored,
      tooLong: tooLong,
      accountChanges: accountChanges,
    ),
  );
}

class GuideV3CardRefineSheet extends StatefulWidget {
  const GuideV3CardRefineSheet({
    super.key,
    required this.originalText,
    required this.spec,
    required this.cardKey,
    required this.ownerUserId,
    required this.session,
    required this.initialCard,
    required this.actions,
    this.restored,
    this.tooLong = false,
    this.accountChanges,
  });

  /// 卡上現在顯示的那一份（這串微調最初的原句，也是錨點）。
  final String originalText;

  /// 出卡時的卡片規格（有效任務另外照每一版的）。
  final GuideV3RefineSpec spec;

  /// 卡片身分的鑰匙（同一張卡的門、這次開 App 期間當成用完）。
  final String cardKey;

  /// 原帳號：剩餘次數只拿這個帳號的；登入的帳號換了就關掉面板。
  final String ownerUserId;
  final GuideV3RefineSession session;
  final GuideV3CardRefineCardState initialCard;
  final GuideV3CardRefineSheetActions actions;

  /// 24 小時內這張卡、這個原句最後一次調好的版本（只能「用這一版」和接著調）。
  final ReplyRefineDraftSnapshot? restored;

  /// 最新一則對話本身就超過上限：不能送出。
  final bool tooLong;

  /// 登入的帳號（換了就關掉面板）。
  final Stream<String?>? accountChanges;

  @override
  State<GuideV3CardRefineSheet> createState() => _GuideV3CardRefineSheetState();
}

class _CardVersion {
  const _CardVersion({
    required this.label,
    required this.text,
    required this.effectiveTask,
    this.requestId,
    this.operation,
    this.original = false,
  });

  final String label;

  /// 一則一行。
  final String text;
  final String effectiveTask;
  final String? requestId;

  /// 產生這一版的完整操作：新調出來的才有；原句、從草稿還原的沒有（沒有「再來一版」）。
  final GuideV3RefineOperation? operation;
  final bool original;
}

class _GuideV3CardRefineSheetState extends State<GuideV3CardRefineSheet> {
  static const _submitDebounce = Duration(milliseconds: 600);

  final _instructionController = TextEditingController();
  final _scrollController = ScrollController();
  final _selectedKey = GlobalKey();
  late final List<_CardVersion> _versions;
  late GuideV3CardRefineCardState _card = widget.initialCard;
  int _selectedIndex = 0;
  int _newVersionCount = 0;
  bool _inFlight = false;
  String? _notice;
  bool _noticeIsError = false;

  /// 待確認的提示改寫（查回時還在處理）；null 用預設那一句。
  String? _pendingText;
  DateTime? _lastSubmitAt;
  bool _wasBusy = false;
  Timer? _dayTimer;
  StreamSubscription<String?>? _accountSubscription;

  @override
  void initState() {
    super.initState();
    final original = widget.originalText.trim();
    _versions = [
      _CardVersion(
        label: '原句',
        text: original,
        effectiveTask: widget.initialCard.effectiveTask ?? widget.spec.task,
        original: true,
      ),
    ];
    _addRestored(widget.restored);
    _wasBusy = widget.session.isBusy(widget.cardKey);
    widget.session.addListener(_onSessionChanged);
    _scheduleDayRefresh();
    _accountSubscription = widget.accountChanges?.listen((userId) {
      if (userId != widget.ownerUserId) _close();
    });
  }

  @override
  void dispose() {
    widget.session.removeListener(_onSessionChanged);
    _dayTimer?.cancel();
    _accountSubscription?.cancel();
    _instructionController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  /// 從草稿還原的版本：只能「用這一版」和接著調。
  bool _addRestored(ReplyRefineDraftSnapshot? restored) {
    final text = restored == null
        ? ''
        : guideV3SplitCardMessages(restored.refinedText).join('\n');
    if (text.isEmpty || _versions.any((version) => version.text == text)) {
      return false;
    }
    _versions.add(
      _CardVersion(
        label: '上次調過的',
        text: text,
        effectiveTask: restored!.effectiveTask ?? _versions.first.effectiveTask,
        requestId: restored.requestId,
      ),
    );
    _selectedIndex = _versions.length - 1;
    return true;
  }

  /// 登入的帳號換了：馬上關掉面板（同意書開在上面也一起關掉）。
  void _close() {
    if (!mounted) return;
    final route = ModalRoute.of(context);
    if (route == null || !route.isActive) return;
    final navigator = Navigator.of(context);
    navigator.popUntil((candidate) => identical(candidate, route));
    if (route.isCurrent) navigator.pop();
  }

  /// 面板開著跨過換日（台灣早上 8 點）也會自己恢復。
  void _scheduleDayRefresh() {
    _dayTimer?.cancel();
    _dayTimer = Timer(
      widget.session.untilNextUtcDay() + const Duration(seconds: 1),
      () {
        if (!mounted) return;
        setState(() {});
        _scheduleDayRefresh();
      },
    );
  }

  /// 另一個面板（或關掉的面板在背景）那一筆做完：重讀這張卡，有新調好的版本就放進來。
  void _onSessionChanged() {
    if (!mounted) return;
    final busy = widget.session.isBusy(widget.cardKey);
    final finishedElsewhere = _wasBusy && !busy && !_inFlight;
    _wasBusy = busy;
    setState(() {});
    if (finishedElsewhere) unawaited(_refreshFromStore());
  }

  Future<void> _refreshFromStore() async {
    final card = await widget.actions.reloadCard();
    final draft = await widget.actions.reloadDraft();
    if (!mounted) return;
    setState(() {
      _card = card;
      if (_addRestored(draft)) _revealSelected();
    });
  }

  Future<void> _reloadCard() async {
    final card = await widget.actions.reloadCard();
    if (!mounted) return;
    setState(() => _card = card);
  }

  _CardVersion get _selected => _versions[_selectedIndex];

  GuideV3RefineAllowanceView get _allowance =>
      widget.session.allowanceFor(widget.ownerUserId);

  bool get _busyElsewhere =>
      widget.session.isBusy(widget.cardKey) && !_inFlight;

  /// 為什麼現在不能送出（null＝可以）。待確認另外用最上面那一條提示。
  String? get _blockReason {
    if (widget.session.disabled) return GuideV3CardRefineTexts.disabled;
    if (widget.tooLong) return GuideV3CardRefineTexts.tooLong;
    if (_card.exhausted || _card.remaining <= 0) {
      return GuideV3CardRefineTexts.cardExhausted;
    }
    if (_allowance.exhaustedToday) return GuideV3CardRefineTexts.freeExhausted;
    if (_busyElsewhere) return GuideV3CardRefineTexts.busy;
    return null;
  }

  bool get _canSend =>
      !_inFlight && _card.pending == null && _blockReason == null;

  bool get _canResume =>
      !_inFlight &&
      !_busyElsewhere &&
      !widget.session.disabled &&
      _card.pending != null;

  bool get _debounced {
    final last = _lastSubmitAt;
    return last != null && DateTime.now().difference(last) < _submitDebounce;
  }

  GuideV3RefineOperation _operationFrom(
    _CardVersion version, {
    required String instruction,
    GuideV3RefineQuick? quick,
  }) =>
      GuideV3RefineOperation(
        startText: version.text,
        instruction: instruction,
        quick: quick,
        spec: widget.spec.withEffectiveTask(version.effectiveTask),
        anchorText: widget.originalText.trim(),
      );

  Future<void> _send(GuideV3RefineOperation operation) async {
    if (!_canSend || _debounced) return;
    setState(() {
      _inFlight = true;
      _notice = null;
      _lastSubmitAt = DateTime.now();
    });
    final outcome = await widget.actions.refine(operation);
    if (!mounted) return;
    await _apply(outcome);
  }

  Future<void> _resume() async {
    if (!_canResume || _debounced) return;
    setState(() {
      _inFlight = true;
      _notice = null;
      _lastSubmitAt = DateTime.now();
    });
    final outcome = await widget.actions.resume();
    if (!mounted) return;
    await _apply(outcome);
  }

  Future<void> _abandon() async {
    final pending = _card.pending;
    if (pending == null || _inFlight) return;
    setState(() => _inFlight = true);
    await widget.actions.abandon(pending.requestId);
    final card = await widget.actions.reloadCard();
    if (!mounted) return;
    setState(() {
      _inFlight = false;
      _card = card;
      _pendingText = null;
      _notice = GuideV3CardRefineTexts.abandoned;
      _noticeIsError = false;
    });
  }

  Future<void> _apply(GuideV3CardRefineOutcome outcome) async {
    switch (outcome) {
      case GuideV3CardRefineDelivered():
        setState(() {
          _inFlight = false;
          _newVersionCount++;
          _versions.add(
            _CardVersion(
              label: '第 $_newVersionCount 版',
              text: outcome.text,
              effectiveTask: outcome.effectiveTask,
              requestId: outcome.requestId,
              operation: outcome.operation,
            ),
          );
          _selectedIndex = _versions.length - 1;
          _card = outcome.card;
          _pendingText = null;
          _instructionController.clear();
        });
        _revealSelected();
      case GuideV3CardRefineStopped(:final reason, :final message):
        final card = await widget.actions.reloadCard();
        if (!mounted) return;
        setState(() {
          _inFlight = false;
          _card = card;
          switch (reason) {
            case GuideV3CardRefineStop.cancelled:
            case GuideV3CardRefineStop.nothingPending:
              break;
            case GuideV3CardRefineStop.maybeCounted:
              _pendingText = message;
            case GuideV3CardRefineStop.pendingExists:
              _pendingText = null;
            default:
              _pendingText = null;
              if (message != null) {
                _notice = message;
                _noticeIsError = true;
              }
          }
        });
    }
  }

  /// 新版本回來時自動選中，並捲到整張卡片看得到。
  void _revealSelected() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = _selectedKey.currentContext;
      if (!mounted || target == null) return;
      Scrollable.ensureVisible(
        target,
        duration: const Duration(milliseconds: 220),
        alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
      );
    });
  }

  void _adopt() {
    final version = _selected;
    if (version.original || _inFlight) return;
    Navigator.of(context).pop(
      GuideV3CardRefineAdoption(
        text: version.text,
        requestId: version.requestId,
        effectiveTask: version.effectiveTask,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.viewInsetsOf(context).bottom;
    final selected = _selected;
    final quickOptions = guideV3RefineQuickOptions(
      effectiveTask: selected.effectiveTask,
      draft: selected.text,
    );
    final blockReason = _blockReason;
    final canSend = _canSend;
    final notice = _notice ?? (_card.pending == null ? blockReason : null);
    final noticeIsError = _notice != null ? _noticeIsError : false;
    return FractionallySizedBox(
      heightFactor: 0.86,
      child: ClipRRect(
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
        child: BrandPageBackground(
          child: SafeArea(
            top: false,
            child: Padding(
              padding: EdgeInsets.fromLTRB(16, 12, 16, 12 + bottomInset),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Align(
                    child: Container(
                      width: 42,
                      height: 4,
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: 0.28),
                        borderRadius: BorderRadius.circular(999),
                      ),
                    ),
                  ),
                  const SizedBox(height: 18),
                  Text(
                    '再調一下',
                    style: AppTypography.titleLarge.copyWith(
                      color: AppColors.onBackgroundPrimary,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    '這張卡還能調 ${_card.remaining} 次・${_allowance.label}',
                    key: const ValueKey('guide-v3-refine-count'),
                    style: AppTypography.bodySmall.copyWith(
                      color: AppColors.onBackgroundSecondary,
                    ),
                  ),
                  if (_card.pending != null) ...[
                    const SizedBox(height: 12),
                    _PendingBanner(
                      text: _pendingText ?? GuideV3CardRefineTexts.maybeCounted,
                      onResume: _canResume ? AppHaptics.onPress(_resume) : null,
                      onAbandon:
                          _inFlight ? null : AppHaptics.onPress(_abandon),
                      resuming: _inFlight,
                    ),
                  ],
                  const SizedBox(height: 16),
                  Expanded(
                    child: ListView(
                      key: const ValueKey('guide-v3-refine-body'),
                      controller: _scrollController,
                      padding: EdgeInsets.zero,
                      children: [
                        for (var i = 0; i < _versions.length; i++)
                          _VersionCard(
                            key: i == _selectedIndex
                                ? _selectedKey
                                : ValueKey('guide-v3-refine-version-$i'),
                            index: i,
                            version: _versions[i],
                            selected: i == _selectedIndex,
                            onTap: _inFlight || i == _selectedIndex
                                ? null
                                : AppHaptics.onPress(
                                    () => setState(() => _selectedIndex = i),
                                  ),
                            onAdopt:
                                _inFlight ? null : AppHaptics.onPress(_adopt),
                            onRetry: !canSend || _versions[i].operation == null
                                ? null
                                : AppHaptics.onPress(
                                    () => _send(_versions[i].operation!),
                                  ),
                          ),
                        const SizedBox(height: 10),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            for (final quick in quickOptions)
                              ActionChip(
                                key: ValueKey(
                                  'guide-v3-refine-quick-${quick.wire}',
                                ),
                                label: Text(quick.label),
                                onPressed: canSend
                                    ? AppHaptics.onPress(
                                        () => _send(
                                          _operationFrom(
                                            selected,
                                            instruction: quick.label,
                                            quick: quick,
                                          ),
                                        ),
                                      )
                                    : null,
                              ),
                          ],
                        ),
                        const SizedBox(height: 16),
                        TextField(
                          key: const ValueKey('guide-v3-refine-instruction'),
                          controller: _instructionController,
                          enabled: canSend,
                          maxLength: kMaxRefineInstructionLength,
                          maxLines: 2,
                          minLines: 1,
                          style: AppTypography.bodyMedium.copyWith(
                            color: AppColors.onBackgroundPrimary,
                          ),
                          decoration: InputDecoration(
                            hintText: '想怎麼調？例如「別提星期六」',
                            hintStyle: AppTypography.bodyMedium.copyWith(
                              color: AppColors.onBackgroundSecondary
                                  .withValues(alpha: 0.6),
                            ),
                            filled: true,
                            fillColor:
                                AppColors.brandInk.withValues(alpha: 0.4),
                            border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(18),
                              borderSide: BorderSide(
                                color: Colors.white.withValues(alpha: 0.12),
                              ),
                            ),
                            enabledBorder: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(18),
                              borderSide: BorderSide(
                                color: Colors.white.withValues(alpha: 0.12),
                              ),
                            ),
                          ),
                          textInputAction: TextInputAction.send,
                          onChanged: (_) => setState(() {}),
                          onSubmitted: canSend ? _submitTyped : null,
                        ),
                        if (notice != null)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: Text(
                              notice,
                              key: const ValueKey('guide-v3-refine-notice'),
                              style: AppTypography.bodySmall.copyWith(
                                color: noticeIsError
                                    ? AppColors.error
                                    : AppColors.onBackgroundSecondary,
                              ),
                            ),
                          ),
                        SizedBox(
                          width: double.infinity,
                          child: ElevatedButton.icon(
                            key: const ValueKey('guide-v3-refine-submit'),
                            onPressed: AppHaptics.onPress(
                              !canSend ||
                                      _instructionController.text.trim().isEmpty
                                  ? null
                                  : () => _submitTyped(
                                        _instructionController.text,
                                      ),
                            ),
                            icon: _inFlight
                                ? const SizedBox(
                                    width: 16,
                                    height: 16,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                    ),
                                  )
                                : const Icon(Icons.tune_rounded),
                            label: Text(_inFlight ? '調整中…' : '照這個指令調'),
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
    );
  }

  void _submitTyped(String text) {
    final instruction = text.trim();
    if (instruction.isEmpty) return;
    unawaited(_send(_operationFrom(_selected, instruction: instruction)));
  }
}

/// 上一次沒拿到結果：選「查回上一次的結果」或「放棄，重新調」（提示在的時候不能開始新的一次）。
class _PendingBanner extends StatelessWidget {
  const _PendingBanner({
    required this.text,
    required this.onResume,
    required this.onAbandon,
    required this.resuming,
  });

  final String text;
  final VoidCallback? onResume;
  final VoidCallback? onAbandon;
  final bool resuming;

  @override
  Widget build(BuildContext context) {
    return Container(
      key: const ValueKey('guide-v3-refine-pending'),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.ctaStart.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.ctaStart.withValues(alpha: 0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            text,
            key: const ValueKey('guide-v3-refine-pending-text'),
            style: AppTypography.bodySmall.copyWith(
              color: AppColors.onBackgroundPrimary,
              height: 1.4,
            ),
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(
                key: const ValueKey('guide-v3-refine-resume'),
                onPressed: onResume,
                child: Text(resuming ? '查回中…' : '查回上一次的結果'),
              ),
              OutlinedButton(
                key: const ValueKey('guide-v3-refine-abandon'),
                onPressed: onAbandon,
                child: const Text('放棄，重新調'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _VersionCard extends StatelessWidget {
  const _VersionCard({
    super.key,
    required this.index,
    required this.version,
    required this.selected,
    required this.onTap,
    required this.onAdopt,
    required this.onRetry,
  });

  final int index;
  final _CardVersion version;
  final bool selected;
  final VoidCallback? onTap;
  final VoidCallback? onAdopt;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final showActions = selected && !version.original;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        key: ValueKey('guide-v3-refine-version-tap-$index'),
        onTap: onTap,
        borderRadius: BorderRadius.circular(18),
        child: Container(
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
          decoration: BoxDecoration(
            color: selected
                ? AppColors.ctaStart.withValues(alpha: 0.12)
                : AppColors.brandInk.withValues(alpha: 0.4),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(
              color: selected
                  ? AppColors.ctaStart.withValues(alpha: 0.5)
                  : Colors.white.withValues(alpha: 0.12),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                version.label,
                style: AppTypography.caption.copyWith(
                  color: selected
                      ? AppColors.ctaStart
                      : AppColors.onBackgroundSecondary,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                version.text,
                key: ValueKey('guide-v3-refine-version-text-$index'),
                // 選中的那一版展開全文；沒選中的單行省略，清單才不會爆長。
                maxLines: selected ? null : 1,
                overflow: selected ? null : TextOverflow.ellipsis,
                style: AppTypography.bodyMedium.copyWith(
                  color: AppColors.onBackgroundPrimary,
                  height: 1.4,
                ),
              ),
              if (showActions) ...[
                const SizedBox(height: 10),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    FilledButton(
                      key: const ValueKey('guide-v3-refine-adopt'),
                      onPressed: onAdopt,
                      child: const Text('用這一版'),
                    ),
                    if (version.operation != null)
                      OutlinedButton(
                        key: const ValueKey('guide-v3-refine-retry'),
                        onPressed: onRetry,
                        child: const Text('再來一版'),
                      ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
