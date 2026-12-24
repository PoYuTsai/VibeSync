import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../../../core/services/storage_service.dart';
import '../../domain/entities/practice_learning_mode.dart';
import '../../domain/entities/practice_profile.dart';
import '../../domain/practice_guide_policy.dart';
import '../repositories/practice_guide_repository.dart';
import '../repositories/practice_local_data_fence.dart';
import '../services/practice_chat_api_service.dart';
import 'practice_chat_providers.dart';

/// 多久內問過伺服器就算新的。已解鎖的，開新的一段不用再問（只有上次選的難度與模式可能在別台換過）；聊成功過、伺服器
/// 說沒有這個功能的，這段時間內不再問，過了再問：開關可能是 App 開著的時候打開的。
const Duration kPracticeGuideFreshFor = Duration(minutes: 5);

/// 還沒聊成功過的短一點。知道還沒解鎖的，別台可能剛解鎖：這段時間內開新的一段不用等，先照手上的開，同時再問一次。
/// 伺服器說沒有這個功能的，隔這麼久就再問：第一局只有一次，開關剛打開時不能等上五分鐘才知道。
const Duration kPracticeGuideFreshForLocked = Duration(minutes: 1);

/// 開新的一段最多等這次的答案多久。
const Duration kPracticeGuideRefreshWait = Duration(seconds: 3);

/// 要顯示權連不上時，隔多久再要、總共要幾次。
const Duration kPracticeGuideClaimRetryDelay = Duration(seconds: 2);
const int kPracticeGuideClaimAttempts = 3;

/// 同一筆偏好遇到版本衝突時最多送幾次；還是不行就留到下次同步。
const int _preferenceAttempts = 3;

/// 剛確認的一回合要講解的一幕。每一回合都是新的物件，聽它的畫面只會收到一次。
class PracticeGuideTurnCue {
  const PracticeGuideTurnCue(this.cue, this.turn);

  final PracticeGuideCue cue;
  final PracticeTurnConfirmed turn;
}

@immutable
class PracticeGuideState {
  const PracticeGuideState(this.account, {this.turnCue});

  final PracticeGuideAccount account;
  final PracticeGuideTurnCue? turnCue;

  /// 可靠的帳號進度；還沒讀到、或沒確認伺服器開著這個功能都是 null。
  PracticeGuideProgress? get progress => switch (account) {
        PracticeGuideAccountReady(:final progress) => progress,
        _ => null,
      };
}

/// 要顯示權的結果：[token] 有值＝可以顯示；[unreachable]＝連不上，還適用的話可以再要；兩個都沒有＝這次不顯示
/// （看過了、用過 Hint，或別台正在顯示）。
typedef PracticeCueClaim = ({String? token, bool unreachable});

/// 現在登入的帳號的首局引導進度：開局要的帳號狀態、資料卡走到哪一步、哪些提醒看過。
///
/// 一個帳號一份，換帳號、清資料時整個重建（[practiceGuideProvider]）。聊天控制器只在開局時同步問 `state.account`、
/// 有事發生時通知這裡，不監聽它，所以進度更新不會重建進行中的對話。
///
/// 這裡的網路都在背景：送不出去的先記在手機上，下次同步再補，任何失敗都不影響聊天、扣額與翻牌。只有伺服器給過這個
/// 帳號進度（確認功能開著）之後，開新的一段才會等它，最多 [kPracticeGuideRefreshWait]；其他時候（開關關著、從沒問到過、
/// 這次問不到、剛登入）都照沒有這個功能，原本能做的一樣都不擋。
class PracticeGuideNotifier extends StateNotifier<PracticeGuideState> {
  PracticeGuideNotifier({
    required String ownerId,
    required PracticeGuideRepository repository,
    required PracticeGuideStore store,
    required bool Function() isCurrent,
    DateTime Function() now = DateTime.now,
  })  : _repository = repository,
        _store = store,
        _isCurrent = isCurrent,
        _now = now,
        super(const PracticeGuideState(PracticeGuideAccountUnknown())) {
    _record = store.load(ownerId) ?? PracticeGuideRecord(ownerId: ownerId);
    _publish();
    unawaited(sync());
  }

  /// 沒有帳號可以綁，固定是 [account]、不連線。
  PracticeGuideNotifier.detached(PracticeGuideAccount account)
      : _repository = null,
        _store = null,
        _isCurrent = _never,
        _now = DateTime.now,
        super(PracticeGuideState(account));

  static bool _never() => false;

  final PracticeGuideRepository? _repository;
  final PracticeGuideStore? _store;
  final bool Function() _isCurrent;
  final DateTime Function() _now;

  PracticeGuideRecord? _record;

  /// 伺服器上一次回答的時間；null＝這次開 App 還沒問到過，或之後要重問卻問不到（[_giveUp]）。
  DateTime? _answeredAt;

  /// 問過、沒問到（[_giveUp]）；[_answeredAt] 有值時不看。
  bool _gaveUp = false;

  /// 上一次問伺服器的時間，沒問到也算；[_askFailed]＝那一次沒問到，之後也還沒問到過。
  DateTime? _askedAt;
  bool _askFailed = false;
  Future<bool>? _syncing;

  /// 這次開 App 送出過聊天，和最近一則送出當下帳號解鎖了沒（那時還不知道就是 null）。
  int _chatsSent = 0;
  bool? _unlockedAtSend;

  /// 通知過的回合（場次＋第幾則回覆）：同一則只算一次。
  final Set<String> _confirmedTurns = {};

  /// 收到回覆時還不知道帳號進度的那一回合，和那之前這台聊成功過沒有：問到了再決定要不要講解。
  ({PracticeTurnConfirmed turn, bool chattedBefore})? _undecidedTurn;

  /// 還是同一個帳號、同一份練習室資料：每一次 await 之後都要再看。
  bool get _live => mounted && _isCurrent();

  // ── 開局要的帳號狀態 ──────────────────────────────────────────────

  PracticeGuideAccount get account => state.account;

  /// 現在就能開新的一段嗎；不行就先等 [prepareNewConversation]。還沒解鎖、或還沒確認伺服器開著這個功能的，能開也在背景
  /// 再問一次（[confirmOpening]）：答案到了、那一段還沒開聊，就照它再定一次。
  bool readyForNewConversation() {
    switch (account) {
      case PracticeGuideAccountUnknown():
        return false;
      case PracticeGuideAccountUnsupported():
        refresh();
        return true;
      case PracticeGuideAccountReady(:final progress):
        final answeredAt = _answeredAt;
        final unlocked = progress.hasSuccessfulChat;
        // 還沒解鎖又送出過聊天：伺服器可能已經成功、只是這台沒收到回覆，一定重新問。
        if (answeredAt == null || (!unlocked && _chatsSent > 0)) return false;
        final freshFor =
            unlocked ? kPracticeGuideFreshFor : kPracticeGuideFreshForLocked;
        if (_now().difference(answeredAt) >= freshFor) return false;
        if (!unlocked) refresh();
        return true;
    }
  }

  /// 開新的一段之前先備好帳號進度，最多等 [kPracticeGuideRefreshWait]。回 [PracticeGuideAccountUnknown] 只有一種：等的
  /// 時候換了帳號，不能拿來開局。
  ///
  /// 已經解鎖不會再變回去，問不到也照記著的開；還沒解鎖的問不到就照沒有這個功能（[_giveUp]）。
  Future<PracticeGuideAccount> prepareNewConversation() async {
    if (readyForNewConversation()) return account;
    final answered =
        await sync().timeout(kPracticeGuideRefreshWait, onTimeout: () => false);
    if (!_live) return const PracticeGuideAccountUnknown();
    if (!answered) {
      _giveUp();
      refresh(); // 等的那一次可能是剛回到前景、網路還沒好就送的：開的同時再問一次。
    }
    return account;
  }

  /// 剛照手上的進度開好的那一段，等這個完成再照 [account] 定一次；null＝不用等。不丟例外。
  ///
  /// 照「還沒解鎖」鎖著開的，沒問到就再問一次，最多等 [kPracticeGuideRefreshWait]；還是問不到就不拿上次的答案來鎖
  /// （[_giveUp]），跟開之前先等的一樣：別台可能已經解鎖。翻牌起手問的那一次可能在揭曉之前就失敗了，也算沒問到。
  Future<void>? confirmOpening() {
    final asking = _syncing;
    if (!_lockedByAnswer) return asking;
    return asking == null && !_askFailed ? null : _confirmLocked(asking);
  }

  Future<void> _confirmLocked(Future<bool>? asking) async {
    final sent = _chatsSent;
    if (asking != null && await asking) return;
    if (_chatsSent != sent) return; // 等的時候送出第一則了：設定不再改，不用再問。
    await sync().timeout(kPracticeGuideRefreshWait, onTimeout: () => false);
    if (!_live || !_askFailed || !_lockedByAnswer) return;
    _droppedAnswerAt = _answeredAt;
    _giveUp();
  }

  /// [_confirmLocked] 放棄的那個「還沒解鎖」是什麼時候問到的。
  DateTime? _droppedAnswerAt;

  /// 現在開新的一段，要不是剛放棄了那個答案，還是會鎖成首局（條件同 [readyForNewConversation]）。
  bool get lockJustDropped {
    final answeredAt = _droppedAnswerAt;
    final now = account;
    return answeredAt != null &&
        now is PracticeGuideAccountUnsupported &&
        now.unreachable &&
        _chatsSent == 0 &&
        _now().difference(answeredAt) < kPracticeGuideFreshForLocked;
  }

  /// 手上的答案是還沒解鎖：開新的一段會鎖成首局。
  bool get _lockedByAnswer => switch (account) {
        PracticeGuideAccountReady(:final progress) =>
          !progress.hasSuccessfulChat,
        _ => false,
      };

  /// 跟伺服器拿最新進度，回有沒有問到；已經有一次在路上就等那一次。不丟例外。
  Future<bool> sync() =>
      _syncing ??= _sync().whenComplete(() => _syncing = null);

  /// 在背景更新一次。伺服器說過沒有這個功能的，離上一次問（[_askedAt]）過了 [kPracticeGuideFreshFor] 才再問；這個帳號
  /// 還沒聊成功過的，過了 [kPracticeGuideFreshForLocked] 就問。
  void refresh() {
    final record = _record;
    final chatted = record != null &&
        (record.hasSuccessfulChat ||
            (record.server?.hasSuccessfulChat ?? false));
    if (_answeredAt != null &&
        account is PracticeGuideAccountUnsupported &&
        _now().difference(_askedAt!) <
            (chatted ? kPracticeGuideFreshFor : kPracticeGuideFreshForLocked)) {
      return;
    }
    unawaited(sync());
  }

  /// 這次問不到：開新的一段不拿上次的答案來鎖（開關可能已經關掉，也可能別台剛解鎖），照沒有這個功能；已經鎖著的那
  /// 一段不動。之後問到了，還沒開聊的那一段再補成首局。
  void _giveUp() {
    _answeredAt = null;
    _gaveUp = true;
    _publish();
  }

  Future<bool> _sync() async {
    final repository = _repository;
    if (repository == null || !_live) return false;
    _askedAt = _now();
    try {
      final reply = await repository.sync();
      if (!_live) return false;
      _accept(reply);
    } catch (error) {
      debugPrint('Practice guide sync failed: ${error.runtimeType}');
      _askFailed = true;
      if (_live && _answeredAt == null) _giveUp();
      return false;
    }
    unawaited(_flush());
    return true;
  }

  /// 收下伺服器的回答。版本比手上舊的不收：晚到的回應不能蓋掉新的。
  void _accept(PracticeGuideReply reply) {
    final record = _record!;
    _answeredAt = _now();
    _askFailed = false;
    switch (reply) {
      case PracticeGuideUnsupported():
        _save(record.copyWith(unsupported: true));
      case PracticeGuideAnswer(:final progress):
        final known = record.server;
        final server = known != null && known.revision > progress.revision
            ? known
            : progress;
        _save(record.copyWith(
          unsupported: false,
          server: server,
          chosenDifficulty:
              _stillWanted(record.chosenDifficulty, server.lastDifficulty),
          chosenMode: _stillWanted(record.chosenMode, server.lastMode),
        ));
    }
    _explainUndecidedTurn();
  }

  /// 收到回覆時還不知道帳號進度的那一回合，現在知道了：該講解的補上，頁面會再看還適不適用。
  void _explainUndecidedTurn() {
    final undecided = _undecidedTurn;
    _undecidedTurn = null;
    final progress = _record!.progress;
    if (undecided == null || progress == null) return;
    final cue = practiceCueAfterTurn(
      undecided.turn,
      progress.copyWith(hasSuccessfulChat: undecided.chattedBefore),
    );
    if (cue != null) {
      _publish(turnCue: PracticeGuideTurnCue(cue, undecided.turn));
    }
  }

  void _save(PracticeGuideRecord record) {
    _record = record;
    unawaited(_store!.save(record));
    _publish();
  }

  void _publish({PracticeGuideTurnCue? turnCue}) {
    final progress = _record!.progress;
    state = PracticeGuideState(
      switch (progress) {
        null => const PracticeGuideAccountUnsupported(),
        // 這次開 App 問到過的才算數；已經解鎖不會變回去，上次記著的也能用。
        _ when _answeredAt != null || progress.hasSuccessfulChat =>
          PracticeGuideAccountReady(progress),
        _ when _gaveUp =>
          const PracticeGuideAccountUnsupported(unreachable: true),
        _ => const PracticeGuideAccountUnknown(),
      },
      turnCue: turnCue ?? state.turnCue,
    );
  }

  // ── 這台發生的事 ──────────────────────────────────────────────────

  /// 資料卡往前走一步。先算數再送，不用等網路才讓人按下一步。
  void advanceSetup(PracticeGuideSetupStep step) {
    final record = _record;
    if (!_live || record == null || step.index <= record.setupStep.index) {
      return;
    }
    _save(record.copyWith(setupStep: step));
    unawaited(_flush());
  }

  /// 一則聊天正要送出。
  void chatSent() {
    _chatsSent++;
    _unlockedAtSend = _record?.progress?.hasSuccessfulChat;
  }

  /// 收到一則確認的 AI 回覆：先用這則之前的進度決定要不要講解，再記下帳號已經成功聊過。
  void confirmTurn(PracticeTurnConfirmed turn) {
    final record = _record;
    if (!_live ||
        record == null ||
        !_confirmedTurns.add('${turn.sessionId}#${turn.aiCount}')) {
      return;
    }
    // 這次還沒問到伺服器也先用上次記著的判斷：真的要顯示時，伺服器會再核對一次。是不是第一次成功看送出
    // 當下的：回覆還在路上時，同步可能已經先知道成功了。那時還不知道進度的，看這台之前聊成功過沒有。
    final chattedBefore = _unlockedAtSend ?? record.hasSuccessfulChat;
    final before = record.progress?.copyWith(hasSuccessfulChat: chattedBefore);
    final cue = before == null ? null : practiceCueAfterTurn(turn, before);
    _undecidedTurn =
        before == null ? (turn: turn, chattedBefore: chattedBefore) : null;
    if (before == null && !chattedBefore) refresh();
    if (!record.hasSuccessfulChat) {
      _save(record.copyWith(hasSuccessfulChat: true));
    }
    if (cue != null) _publish(turnCue: PracticeGuideTurnCue(cue, turn));
    // 伺服器自己看得到這則回覆：第一次成功時同步一次，把它併進帳號進度。
    if (before?.hasSuccessfulChat == false) unawaited(sync());
  }

  /// 玩家主動要的 Hint 成功拿到了（預取的不算）：之後不再提醒。
  void hintDelivered() {
    final record = _record;
    if (!_live || record == null || record.hasUsedHint) return;
    _save(record.copyWith(hasUsedHint: true));
  }

  /// 真的切換成功的一次主動選擇；只記換的那一欄。
  void setupChosen({
    PracticeDifficultyPreference? difficulty,
    PracticeLearningMode? mode,
  }) {
    final record = _record;
    if (!_live || record == null || state.progress == null) return;
    _save(record.copyWith(
      chosenDifficulty: difficulty == null
          ? record.chosenDifficulty
          : PracticeGuideChoice(
              difficulty,
              base: record.server?.lastDifficulty,
              fresh: true,
            ),
      chosenMode: mode == null
          ? record.chosenMode
          : PracticeGuideChoice(
              mode,
              base: record.server?.lastMode,
              fresh: true,
            ),
    ));
    unawaited(_flush());
  }

  // ── 三個提醒的顯示權 ──────────────────────────────────────────────

  /// 跟伺服器要這一幕的顯示權。同一個 [requestId] 重送會拿到同一個結果。
  Future<PracticeCueClaim> claimCue(
    PracticeGuideCue cue, {
    required String requestId,
  }) async {
    const denied = (token: null, unreachable: false);
    final repository = _repository;
    if (repository == null || !_live) return denied;
    try {
      final reply = await repository.claim(cue, requestId: requestId);
      if (!_live) return denied;
      _accept(reply);
      return (
        token: reply is PracticeGuideAnswer ? reply.claimToken : null,
        unreachable: false,
      );
    } catch (error) {
      debugPrint('Practice guide claim failed: ${error.runtimeType}');
      return (token: null, unreachable: _live);
    }
  }

  /// 這一幕真的出現在畫面上了：先記在手機上，再跟伺服器確認；連不上就留著 token，下次同步再確認。
  void cueShown(PracticeGuideCue cue, String claimToken) {
    final record = _record;
    if (!_live || record == null) return;
    _save(record.copyWith(shownCues: {...record.shownCues, cue: claimToken}));
    unawaited(_flush());
  }

  /// 拿到顯示權卻沒顯示：還回去，別台才能用。還不成也沒關係，顯示權到期會自己失效。
  Future<void> releaseCue(PracticeGuideCue cue, String claimToken) async {
    final repository = _repository;
    if (repository == null || !_live) return;
    try {
      final reply = await repository.release(cue, claimToken: claimToken);
      if (_live) _accept(reply);
    } catch (error) {
      debugPrint('Practice guide release failed: ${error.runtimeType}');
    }
  }

  // ── 補送 ──────────────────────────────────────────────────────────

  bool _flushing = false;
  bool _flushAgain = false;

  bool get _canFlush => _live && _record?.progress != null;

  /// 把手機上先記的事補給伺服器，一次一件。連不上就停，留到下次同步。
  Future<void> _flush() async {
    if (_flushing) {
      _flushAgain = true;
      return;
    }
    _flushing = true;
    try {
      do {
        _flushAgain = false;
        await _flushSetupStep();
        await _flushShownCues();
        await _flushChoices();
      } while (_flushAgain);
    } catch (error) {
      debugPrint('Practice guide flush failed: ${error.runtimeType}');
      if (_live) {
        final record = _record!;
        _save(record.copyWith(
          chosenDifficulty: record.chosenDifficulty?.delayed(),
          chosenMode: record.chosenMode?.delayed(),
        ));
      }
    } finally {
      _flushing = false;
    }
  }

  Future<void> _flushSetupStep() async {
    if (!_canFlush) return;
    final step = _record!.setupStep;
    if (step.index <= _record!.server!.setupStep.index) return;
    final reply = await _repository!.advance(step);
    if (_live) _accept(reply);
  }

  Future<void> _flushShownCues() async {
    for (final cue in PracticeGuideCue.values) {
      if (!_canFlush) return;
      final token = _record!.shownCues[cue];
      if (token == null) continue;
      final reply = await _repository!.ack(cue, claimToken: token);
      if (!_live) return;
      if (reply is PracticeGuideAnswer) {
        final record = _record!;
        _record = record.copyWith(shownCues: {...record.shownCues, cue: null});
      }
      _accept(reply);
    }
  }

  Future<void> _flushChoices() async {
    for (var attempt = 0; attempt < _preferenceAttempts; attempt++) {
      if (!_canFlush) return;
      final sent = _record!;
      if (sent.chosenDifficulty == null && sent.chosenMode == null) return;
      final reply = await _repository!.savePreference(
        expectedRevision: sent.server!.revision,
        difficulty: sent.chosenDifficulty?.value,
        mode: sent.chosenMode?.value,
      );
      if (!_live) return;
      final conflict = reply is PracticeGuideAnswer &&
          reply.outcome == PracticeGuideOutcome.revisionConflict;
      if (reply is PracticeGuideAnswer && !conflict) {
        // 寫進去了，或帳號還不能自選（這筆不算數）。送出之後又改的那一筆留著，下一輪再送。
        final record = _record!;
        _record = record.copyWith(
          chosenDifficulty:
              identical(record.chosenDifficulty, sent.chosenDifficulty)
                  ? null
                  : record.chosenDifficulty,
          chosenMode: identical(record.chosenMode, sent.chosenMode)
              ? null
              : record.chosenMode,
        );
      }
      _accept(reply);
      if (!conflict) return;
    }
  }

  /// 伺服器那一欄現在是 [current]，這筆選擇還要不要留：已經一樣就不用；拖到之後才補送、而別台已經改過的也不留。
  static PracticeGuideChoice<T>? _stillWanted<T extends Enum>(
    PracticeGuideChoice<T>? choice,
    T? current,
  ) {
    if (choice == null || choice.value == current) return null;
    if (choice.base == current) return choice;
    return choice.fresh
        ? PracticeGuideChoice(choice.value, base: current, fresh: true)
        : null;
  }
}

/// 聊天頁上的一個提醒（第 16、17、18 幕），從「該講解了」到「收起來」。一頁一份，一次最多一個。
///
/// 候選 → 要到顯示權 → 再看一次還適不適用 → 顯示。暫時被擋住就先等；過期就放掉並還回顯示權，沒顯示過的不算看過。
class PracticeGuideCueSession extends ChangeNotifier {
  PracticeGuideCueSession(this._guide);

  /// 每次都取現在這個帳號的那一份。
  final PracticeGuideNotifier Function() _guide;

  PracticeGuideCue? _cue;
  bool _visible = false;
  PracticeCueFit _fit = PracticeCueFit.wait;

  /// 這個候選跟伺服器要顯示權時用的識別，重送、被擋住後再要都是同一個。
  String _requestId = '';
  int _failures = 0;
  bool _claiming = false;
  Timer? _retry;

  /// 拿到了、還沒回報「真的出現了」的顯示權，和它的帳號。
  ({PracticeGuideNotifier guide, String token})? _lease;

  /// 換候選或收起來時加一：晚回來的顯示權對不上就還回去。
  int _ticket = 0;

  /// 正在顯示的提醒。
  PracticeGuideCue? get visible => _visible ? _cue : null;

  /// 顯示中或等著顯示的提醒；頁面拿它算 [update] 要的適用狀態。
  PracticeGuideCue? get current => _cue;

  /// 有新的一幕該講解：蓋掉上一個。
  void offer(PracticeGuideCue cue) {
    dismiss();
    _cue = cue;
    _fit = PracticeCueFit.wait;
    _requestId = const Uuid().v4();
    _failures = 0;
  }

  /// 頁面每次畫完都告訴這裡現在適不適用。
  void update(PracticeCueFit fit) {
    if (_cue == null) return;
    _fit = fit;
    switch (fit) {
      case PracticeCueFit.drop:
        dismiss();
      case PracticeCueFit.wait:
        break;
      case PracticeCueFit.show:
        if (!_visible && !_claiming && _retry == null) unawaited(_claim());
    }
  }

  Future<void> _claim() async {
    final cue = _cue!;
    final ticket = _ticket;
    final guide = _guide();
    _claiming = true;
    final claim = await guide.claimCue(cue, requestId: _requestId);
    final token = claim.token;
    if (ticket != _ticket) {
      if (token != null) unawaited(guide.releaseCue(cue, token));
      return;
    }
    _claiming = false;
    if (token != null) {
      _lease = (guide: guide, token: token);
      // 等的時候被擋住了：候選留著，看得到時再要一次。
      if (_fit != PracticeCueFit.show) return;
      _visible = true;
      notifyListeners();
    } else if (claim.unreachable && ++_failures < kPracticeGuideClaimAttempts) {
      _retry = Timer(kPracticeGuideClaimRetryDelay, () {
        _retry = null;
        update(_fit);
      });
    } else {
      dismiss();
    }
  }

  /// 顯示中的提醒真的畫在畫面上了。回這是不是第一次（同一個提醒重畫不算）。
  bool reportShown() {
    final lease = _lease;
    if (!_visible || lease == null) return false;
    _lease = null;
    lease.guide.cueShown(_cue!, lease.token);
    return true;
  }

  /// 收起來：按 ×、開始打字、點了被講解的東西、離開，或不再適用。
  void dismiss() {
    final cue = _cue;
    final lease = _lease;
    final wasVisible = _visible;
    _ticket++;
    _cue = null;
    _visible = false;
    _claiming = false;
    _lease = null;
    _retry?.cancel();
    _retry = null;
    if (cue != null && lease != null) {
      unawaited(lease.guide.releaseCue(cue, lease.token));
    }
    if (wasVisible) notifyListeners();
  }

  @override
  void dispose() {
    _visible = false; // 頁面正在收掉，不用再通知它。
    dismiss();
    super.dispose();
  }
}

/// 首局引導進度的手機存放處（加密 settings box）。
final practiceGuideStoreProvider = Provider<PracticeGuideStore>((ref) {
  return HivePracticeGuideStore(() => StorageService.settingsBox);
});

/// 替一個帳號做出讀寫伺服器進度的東西：每一次送出前都過 [PracticeRequestGuard]。測試換成假的就不打網路。
typedef PracticeGuideRepositoryFactory = PracticeGuideRepository Function(
  String ownerId,
  PracticeRequestGuard guard,
);

final practiceGuideRepositoryFactoryProvider =
    Provider<PracticeGuideRepositoryFactory>((ref) {
  final send = ref.watch(practiceAuthorizedInvokerProvider);
  return (ownerId, guard) => ApiPracticeGuideRepository(
        PracticeChatApiService(invoker: guard.bind(send)),
      );
});

/// 現在這個帳號的首局引導進度。資料關卡一變（換帳號、開始整理、整理好、清不掉、登出）就整個重建，上一個帳號的
/// 進度、候選與還在路上的結果都不留。第一次有人用到（圖鑑、聊天頁）就開始同步。
final practiceGuideProvider =
    StateNotifierProvider<PracticeGuideNotifier, PracticeGuideState>((ref) {
  ref.watch(practiceDataAccessProvider);
  final gate = ref.read(practiceDataGateProvider);
  final access = gate.access;
  final ownerId = access.ownerId;
  if (!access.isReady || ownerId == null) {
    // 放行了卻沒有資料主人（沒掛關卡的測試環境）就沒有帳號進度可談，照沒有這個功能。
    return PracticeGuideNotifier.detached(
      access.isReady
          ? const PracticeGuideAccountUnsupported()
          : const PracticeGuideAccountUnknown(),
    );
  }
  final fence = PracticeLocalDataFence(
    currentEpoch: ref.read(practiceLocalDataEpochProvider),
    currentAccess: () => gate.access,
  );
  return PracticeGuideNotifier(
    ownerId: ownerId,
    repository: ref.read(practiceGuideRepositoryFactoryProvider)(
      ownerId,
      PracticeRequestGuard(
        ownerId: ownerId,
        isStale: () => fence.isStale,
        credentials: ref.read(practiceSessionCredentialsProvider),
      ),
    ),
    store: FencedPracticeGuideStore(
      ref.read(practiceGuideStoreProvider),
      fence,
    ),
    isCurrent: () => !fence.isStale,
  );
});
