/// 任務卡「再調一下」的協調器（#128 規格 3.2–3.7）。跟一般微調（`ReplyIterationCoordinator`）分開：不讀、也不寫
/// 一般微調的 pending 身分，每按一次就是新的 requestId（只在同一次的自動重試裡沿用），伺服器一律不扣則數。
///
/// 每一次送出都在同一張卡的門裡（[GuideV3RefineSession.withCardLane]）：
/// 1. 拿到門之後重讀這張卡已經成功的次數，滿 3 次就不送（等著的面板不能用自己手上的舊計數送出第 4 次）。
/// 2. 送出前先把這一次存成待確認（App 被關掉、回應沒收到時，下次打開還能查回）。
/// 3. 結果分三種：一定沒算（清掉待確認）、可能已計次（留著待確認，面板最上面顯示提示）、確認已計次（清掉）。
/// 4. 成功：核對帳號 → 記計數 → 存草稿 → 再核對帳號 → 交給畫面（先記再給），都在放開門之前。
///
/// 傳輸、Hive、登入狀態都由 composition root（`analysis_providers.dart`）注入。
library;

import 'dart:convert';

import '../../conversation/domain/entities/session_context.dart';
import '../domain/entities/guide_v3_refine.dart';
import '../domain/entities/guide_v3_refine_context.dart';
import '../domain/entities/guide_v3_refine_record.dart';
import '../domain/entities/guide_v3_result.dart';
import 'analysis_run_preparer.dart';
import 'guide_v3_refine_session.dart';
import 'ports/guide_v3_card_refine_port.dart';
import 'ports/guide_v3_refine_send_port.dart';
import 'ports/reply_refine_draft_port.dart';

/// 面板上的字（任務卡的文案都不提「則」）。
abstract final class GuideV3CardRefineTexts {
  static const maybeCounted = '上一次的調整沒有拿到結果，可能已經算過 1 次免費。';
  static const stillSettling = '還在處理，請稍後再查';
  static const abandoned = '之後再調會算新的一次；上一次如果已經算過，不會退回。';
  static const confirmedCounted = '上一次沒有完成，已經算過 1 次免費，結果拿不回來。要再試請再按一次（會算新的一次）。';
  static const freeExhausted = '今天的免費次數用完了，早上 8 點重新計算';
  static const lostLastFree = '這次沒有送成，沒有用掉免費次數，請再按一次。';
  static const disabled = '這個功能暫時不能用。';
  static const replayMismatch = '這次沒有送成，請再按一次。';
  static const notSentAccountChanged = '帳號已切換，這次沒有送出，不會用掉免費次數。';

  /// 查回時：上一次那一筆可能已經算過，不能說「不會用掉」（程式主審第 2 輪 P2-2）。
  static const notSentAccountChangedMaybeCounted =
      '帳號已切換，這次沒有送出。上一次可能已經算過 1 次免費。';
  static const firstSendAccountMismatch = '帳號已切換，這次沒有用掉免費次數。';
  static const stoppedAfterSend = '帳號已切換，已停止重送。';
  static const relogin = '登入狀態有問題，請重新登入後再試。這次不會用掉免費次數。';

  /// 之前送出過或查回中：上一次那一筆可能已經算過，不能說「不會用掉」（程式主審第 2 輪 P2-2）。
  static const reloginMaybeCounted = '登入狀態有問題，請重新登入後再試。上一次可能已經算過 1 次免費。';
  static const offline = '沒有連上網路，這次沒有送出。';
  static const invalidResult = '這次沒有調出可用的版本，請再試一次。';
  static const tooLong = '這段對話太長，這張卡沒辦法再調';
  static const cardExhausted = '這張卡調過 3 次了，挑一版送出，或換一張卡試試';
  static const busy = '這張卡正在調整中';
  static const generic = '這次沒有送成，請再按一次。';
}

/// 一張卡現在的狀態（面板用）。
class GuideV3CardRefineCardState {
  const GuideV3CardRefineCardState({
    required this.used,
    required this.exhausted,
    this.pending,
    this.effectiveTask,
  });

  const GuideV3CardRefineCardState.empty()
      : used = 0,
        exhausted = false,
        pending = null,
        effectiveTask = null;

  /// 已經成功的次數。
  final int used;

  /// 不能再送出（滿 3 次，或這次開 App 期間當成用完）。
  final bool exhausted;

  /// 上一次沒拿到結果的那一次（可能已計次）。
  final GuideV3RefinePending? pending;

  /// 這張卡現在的有效任務（按「用這一版」寫入的；沒有就照出卡的任務）。
  final String? effectiveTask;

  /// 這張卡還能調幾次。
  int get remaining => exhausted
      ? 0
      : (kGuideV3CardRefineMaxRounds - used)
          .clamp(0, kGuideV3CardRefineMaxRounds);
}

sealed class GuideV3CardRefineOutcome {
  const GuideV3CardRefineOutcome();
}

/// 拿到新的一版：已經記進這張卡的計數（[counted] 為 false 時寫不進去，這張卡這次開 App 期間當成用完）、存好草稿。
final class GuideV3CardRefineDelivered extends GuideV3CardRefineOutcome {
  const GuideV3CardRefineDelivered({
    required this.text,
    required this.requestId,
    required this.operation,
    required this.card,
    required this.counted,
  });

  /// 一則一行（照伺服器定稿的拆則）。
  final String text;
  final String requestId;

  /// 產生這一版的完整操作（「再來一版」照它重送）。
  final GuideV3RefineOperation operation;
  final GuideV3CardRefineCardState card;
  final bool counted;

  /// 這一版的有效任務（只用來顯示這一版的快捷指令；按「用這一版」才寫進卡片紀錄）。
  String get effectiveTask => operation.resultEffectiveTask;
}

enum GuideV3CardRefineStop {
  /// 畫面不要了（離開分析、重新分析開始）：不顯示。
  cancelled,

  /// 拿到門之後重讀到這張卡已經用完。
  cardExhausted,

  /// 這張卡有一筆上一次沒拿到結果：先選查回或放棄。
  pendingExists,

  /// 查回時發現待確認那一筆已經不在（別的面板處理掉了）：重新讀卡片就好。
  nothingPending,

  /// 可能已計次：待確認留著，面板最上面顯示提示。
  maybeCounted,

  /// 確認已計次（`GUIDE_V3_REFINE_CLAIM_ORPHANED`）：待確認清掉。
  confirmedCounted,

  /// 今天的免費次數用完（`GUIDE_V3_REFINE_FREE_EXHAUSTED`，剩 0 或沒帶）。
  freeExhausted,

  /// 功能停用（`GUIDE_V3_REFINE_DISABLED`）：這次開 App 期間不再給入口。
  disabled,

  /// 帳號換了。
  accountChanged,

  /// 登入狀態有問題。
  relogin,

  /// 其他：沒有新版本，[GuideV3CardRefineStopped.message] 說明。
  failed,
}

/// 沒有新的一版。
final class GuideV3CardRefineStopped extends GuideV3CardRefineOutcome {
  const GuideV3CardRefineStopped(this.reason, {this.message});

  final GuideV3CardRefineStop reason;
  final String? message;
}

class GuideV3CardRefineCoordinator {
  GuideV3CardRefineCoordinator({
    required GuideV3CardRefinePort records,
    required ReplyRefineDraftPort drafts,
    required GuideV3RefineSend send,
    required GuideV3RefineSession session,
    required String Function() newRequestId,
    required String? Function() currentUserId,
    int Function()? localDataEpoch,
    DateTime Function()? now,
  })  : _records = records,
        _drafts = drafts,
        _send = send,
        _session = session,
        _newRequestId = newRequestId,
        _currentUserId = currentUserId,
        _localDataEpoch = localDataEpoch ?? _noLocalDataEpoch,
        _now = now ?? DateTime.now;

  final GuideV3CardRefinePort _records;
  final ReplyRefineDraftPort _drafts;
  final GuideV3RefineSend _send;
  final GuideV3RefineSession _session;
  final String Function() _newRequestId;
  final String? Function() _currentUserId;

  /// 本機資料的世代（`StorageService.localDataEpoch`）：登出、刪帳號清掉本機資料時一開始就往前。
  final int Function() _localDataEpoch;
  final DateTime Function() _now;

  static int _noLocalDataEpoch() => 0;

  /// Hive 寫不進去的待確認才記在記憶體：這次開 App 期間照樣能查回（App 被關掉之後才查不回）。一天後不算（跟整份紀錄
  /// 一樣），帳號換了就跟著協調器一起重建（composition root），本機資料被清掉之後（世代變了）也不算。
  final Map<String, ({GuideV3RefinePending pending, int epoch})>
      _pendingInMemory = {};

  GuideV3RefineSession get session => _session;

  /// 草稿分區：卡片身分＋卡片規格（出卡時的，不含之後的有效任務），再由草稿鍵加上原句雜湊。填空或採用後原句換了，
  /// 不會讀回舊起點的稿；不同片段、文字一樣的卡也不會互相帶稿。舊格式的草稿列不讀。
  static String draftScope(
    GuideV3CardIdentity identity,
    GuideV3RefineSpec spec,
  ) =>
      jsonEncode([
        'guide_v3_card:v2',
        identity.key,
        spec.withEffectiveTask(spec.task).toJson(),
      ]);

  /// 讀這張卡的紀錄。讀不到就當沒有（每張卡 3 次是體驗上的上限，不是安全邊界）。
  Future<GuideV3CardRefineCardState> loadCard(
    GuideV3CardIdentity identity,
  ) async =>
      _stateOf(identity, await _loadQuietly(identity));

  /// 讀回這張卡、這個原句最近一次的稿。讀不到就當沒有（只是方便用的快取，不能為了它擋住面板）。
  Future<ReplyRefineDraftSnapshot?> restoreDraft({
    required GuideV3CardIdentity identity,
    required String originText,
    required GuideV3RefineSpec spec,
  }) async {
    try {
      return await _drafts.loadFor(
        ownerUserId: identity.ownerUserId,
        originText: originText,
        scope: draftScope(identity, spec),
      );
    } catch (_) {
      return null;
    }
  }

  /// 按「用這一版」：把那一版的有效任務寫進這張卡（之後重開面板、從草稿還原都照它）。寫不進去不擋採用。
  Future<void> adopt(
    GuideV3CardIdentity identity, {
    required String effectiveTask,
  }) async {
    try {
      await _records.setEffectiveTask(identity, effectiveTask);
    } catch (_) {}
  }

  /// 按「放棄，重新調」：清掉待確認那一筆。之後再調是新的一次。
  Future<void> abandonPending(
    GuideV3CardIdentity identity,
    String requestId,
  ) =>
      _clearPendingQuietly(identity, requestId);

  /// 按快捷指令、自己打字、按「再來一版」：新的一次（新的 requestId）。
  ///
  /// [isStillCurrent]＝這份分析結果還在、沒有重新分析（每一次 HTTP 前看；關掉面板不算，那一筆照樣做完）。
  /// [isPanelOpen]＝面板還在：用量同步只在原帳號、面板還在時做。
  Future<GuideV3CardRefineOutcome> refine({
    required GuideV3CardIdentity identity,
    required GuideV3RefineOperation operation,
    required AuxiliaryAnalysisContext context,
    required SessionContext? sessionContext,
    required bool Function() isStillCurrent,
    required bool Function() isPanelOpen,
  }) =>
      _run(
        identity: identity,
        operation: operation,
        freshContext: contextSnapshot(context, sessionContext),
        isStillCurrent: isStillCurrent,
        isPanelOpen: isPanelOpen,
      );

  /// 按「查回上一次的結果」：用待確認那一筆的 requestId、完整操作與當時的背景資料原樣再送一次（照樣排隊、重讀次數；
  /// 程式主審第 1 輪 P1-1）。現在的對話、名稱、背景資料變了也不影響。
  Future<GuideV3CardRefineOutcome> resumePending({
    required GuideV3CardIdentity identity,
    required bool Function() isStillCurrent,
    required bool Function() isPanelOpen,
  }) =>
      _run(
        identity: identity,
        operation: null,
        freshContext: null,
        isStillCurrent: isStillCurrent,
        isPanelOpen: isPanelOpen,
      );

  /// 這一次送出的背景資料快照（對話、情境、摘要、風格、名稱都在任務卡的重播雜湊裡）。
  static GuideV3RefineContext contextSnapshot(
    AuxiliaryAnalysisContext context,
    SessionContext? sessionContext,
  ) =>
      GuideV3RefineContext(
        messages: List.unmodifiable(
          context.requestMessages.map(GuideV3RefineContextMessage.fromMessage),
        ),
        session: sessionContext == null
            ? null
            : GuideV3RefineContextSession.fromSessionContext(sessionContext),
        conversationSummary: context.conversationSummary,
        partnerSummary: context.partnerSummary,
        effectiveStyleContext: context.effectiveStyleContext,
        knownContactName: context.knownContactName,
      );

  Future<GuideV3CardRefineOutcome> _run({
    required GuideV3CardIdentity identity,
    required GuideV3RefineOperation? operation,
    required GuideV3RefineContext? freshContext,
    required bool Function() isStillCurrent,
    required bool Function() isPanelOpen,
  }) {
    // 按下去那一刻的本機資料世代，在排隊之前就記下來。之後換了帳號，或登出、刪帳號清掉了本機資料（世代變了），這一筆
    // 就不再寫任何東西、不交給畫面，不會把清掉的計數、待確認和背景資料寫回去（程式主審第 2 輪 P2-3）。排隊等門的時候
    // 被清掉，進門時馬上比得出來（#136 程式主審第 1 輪 P2-1：原本進門後才記，排隊中的那一筆會記到清理後的世代，把舊的
    // 背景資料存回去）。每一次寫入都是核對完馬上呼叫，中間沒有 await；Hive 那一份從呼叫到進盒子也沒有 await，清理又是
    // 一開始就換世代。
    final epoch = _localDataEpoch();
    return _session.withCardLane(identity.key, () async {
      if (!isStillCurrent()) {
        return const GuideV3CardRefineStopped(GuideV3CardRefineStop.cancelled);
      }
      final owner = identity.ownerUserId;
      bool stale() => _currentUserId() != owner || _localDataEpoch() != epoch;
      // 進門時馬上核對：不是原帳號，或排隊的時候本機資料被清掉了，就不讀、不送、不寫。
      if (stale()) {
        return GuideV3CardRefineStopped(
          GuideV3CardRefineStop.accountChanged,
          message: operation == null
              ? GuideV3CardRefineTexts.notSentAccountChangedMaybeCounted
              : GuideV3CardRefineTexts.notSentAccountChanged,
        );
      }

      // 拿到門之後重讀：等著的面板不能用自己手上的舊計數送出第 4 次。
      final record = await _loadQuietly(identity);
      final existing = _pendingOf(identity, record);
      final resume = operation == null;
      // 查回一個已經記過計數的 requestId 不會多算一次（伺服器重播），滿 3 次也照樣能查回（程式主審第 1 輪 P2-1）。
      final replayOfCounted = resume &&
          existing != null &&
          (record?.succeeded.contains(existing.requestId) ?? false);
      if (!replayOfCounted &&
          (_session.isMarkedExhausted(identity.key) ||
              (record?.exhausted ?? false))) {
        return const GuideV3CardRefineStopped(
          GuideV3CardRefineStop.cardExhausted,
          message: GuideV3CardRefineTexts.cardExhausted,
        );
      }

      final GuideV3RefinePending pending;
      if (resume) {
        if (existing == null) {
          return const GuideV3CardRefineStopped(
            GuideV3CardRefineStop.nothingPending,
          );
        }
        pending = existing;
      } else {
        if (existing != null) {
          return const GuideV3CardRefineStopped(
            GuideV3CardRefineStop.pendingExists,
            message: GuideV3CardRefineTexts.maybeCounted,
          );
        }
        pending = GuideV3RefinePending(
          requestId: _newRequestId(),
          operation: operation,
          context: freshContext!,
          sentAt: _now().toUtc(),
        );
      }
      // 讀紀錄的時候換了帳號，或本機資料被清掉了：不送、不寫。
      if (stale()) {
        return GuideV3CardRefineStopped(
          GuideV3CardRefineStop.accountChanged,
          message: resume
              ? GuideV3CardRefineTexts.notSentAccountChangedMaybeCounted
              : GuideV3CardRefineTexts.notSentAccountChanged,
        );
      }
      if (!resume) {
        // 送出前先存成待確認（連同這一次的背景資料）；寫不進去照樣送（只是 App 被關掉之後查不回）。
        await _savePendingQuietly(identity, pending, stale: stale);
      }
      final requestId = pending.requestId;
      final op = pending.operation;

      _session.beginSend(owner);
      GuideV3RefineHttpOutcome outcome;
      try {
        outcome = await _send(
          GuideV3RefineRequest(
            context: pending.context,
            userDraft: op.startText,
            refineInstruction: op.instruction,
            anchorText: op.anchorText,
            spec: op.spec,
            quick: op.quick,
            requestId: requestId,
            expectedUserId: owner,
          ),
          stillWanted: isStillCurrent,
        );
      } catch (_) {
        // 傳輸本身不該丟；真的丟了就當成可能已計次（不能確定沒送出）。
        outcome = const GuideV3RefineHttpUncertain(lastCode: 'CLIENT_ERROR');
      }

      return switch (outcome) {
        GuideV3RefineHttpSuccess() => _onSuccess(
            identity: identity,
            pending: pending,
            record: record,
            success: outcome,
            isPanelOpen: isPanelOpen,
            stale: stale,
          ),
        GuideV3RefineHttpRejected() => _onRejected(
            identity: identity,
            requestId: requestId,
            resume: resume,
            rejected: outcome,
            isPanelOpen: isPanelOpen,
            stale: stale,
          ),
        GuideV3RefineHttpUncertain() => _onUncertain(
            owner: owner,
            resume: resume,
            uncertain: outcome,
          ),
        GuideV3RefineHttpNotSent() => _onNotSent(
            identity: identity,
            requestId: requestId,
            resume: resume,
            notSent: outcome,
            stale: stale,
          ),
      };
    });
  }

  Future<GuideV3CardRefineOutcome> _onSuccess({
    required GuideV3CardIdentity identity,
    required GuideV3RefinePending pending,
    required GuideV3CardRefineRecord? record,
    required GuideV3RefineHttpSuccess success,
    required bool Function() isPanelOpen,
    required bool Function() stale,
  }) async {
    final owner = identity.ownerUserId;
    final requestId = pending.requestId;
    final operation = pending.operation;
    // 先核對：換了帳號，或本機資料被清掉了（登出、刪帳號），就不交給畫面、不更新次數、不寫任何東西。待確認留在原處，
    // 原帳號回來還能查回（伺服器會重播）；被清掉了就是清掉了。
    if (stale()) return _stoppedAfterSend(identity, requestId);

    final refined = success.result.optimizedMessage?.optimized.trim() ?? '';
    final lines = guideV3SplitCardMessages(refined);
    // 只收伺服器標了「已過任務卡定稿」的結果，原稿有空格時也要照則留住空格。
    if (success.body['guideV3CardChecked'] != true ||
        lines.isEmpty ||
        !guideV3RefineKeepsBlanks(
          guideV3SplitCardMessages(operation.startText),
          lines,
        )) {
      await _clearPendingQuietly(identity, requestId, stale: stale);
      _endSendWithUsage(owner, success.body, isPanelOpen);
      return const GuideV3CardRefineStopped(
        GuideV3CardRefineStop.failed,
        message: GuideV3CardRefineTexts.invalidResult,
      );
    }

    // 先記再給：先存結果（草稿）→ 再核對 → 記計數 → 再核對 → 交給畫面，都在放開門之前。結果存下來之前待確認一直
    // 留著：中間 App 被關掉或草稿寫不進去，之後還能用同一個 requestId 查回（伺服器重播、不再計次；程式主審第 1 輪
    // P2-1）。上面核對完到存草稿中間沒有 await。
    final text = lines.join('\n');
    var resultSaved = false;
    try {
      await _drafts.save(
        ownerUserId: owner,
        originText: operation.anchorText,
        refinedText: text,
        requestId: requestId,
        scope: draftScope(identity, operation.spec),
        effectiveTask: operation.resultEffectiveTask,
      );
      resultSaved = true;
    } catch (_) {}
    // 存草稿的時候換了帳號，或本機資料被清掉了：計數、待確認都不再寫（不然會把清掉的背景資料寫回去），也不交給畫面
    // （規格 3.4「存完草稿再核對一次」；程式主審第 2 輪 P2-3）。
    if (stale()) return _stoppedAfterSend(identity, requestId);
    var counted = true;
    try {
      // 結果存下來了才清掉同一個 requestId 的待確認；沒存下來，計數和這一筆待確認在同一次寫入裡一起寫進去，不先清
      // 再補（程式主審第 2 輪 P2-1）。核對完到這裡中間沒有 await。
      await _records.recordSuccess(
        identity,
        requestId,
        keepPending: resultSaved ? null : pending,
      );
    } catch (_) {
      // 計數寫不進去：這張卡這次開 App 期間當成用完；待確認留在原處。
      counted = false;
      _session.markExhausted(identity.key);
    }
    // 結果存下來了，或待確認已經跟計數一起寫進 Hive：記憶體那一份不用了。
    if (resultSaved || counted) _forgetPending(identity, requestId);

    if (stale()) return _stoppedAfterSend(identity, requestId);
    _endSendWithUsage(owner, success.body, isPanelOpen);

    final alreadyCounted = record?.succeeded.contains(requestId) ?? false;
    final used = (record?.successCount ?? 0) + (alreadyCounted ? 0 : 1);
    return GuideV3CardRefineDelivered(
      text: text,
      requestId: requestId,
      operation: operation,
      counted: counted,
      card: GuideV3CardRefineCardState(
        used: used,
        exhausted: !counted || used >= kGuideV3CardRefineMaxRounds,
        effectiveTask: record?.effectiveTask,
      ),
    );
  }

  /// 換了帳號或本機資料被清掉了：放開這一次、不交給畫面。盒子不再碰；記憶體那一份（Hive 寫不進去才有）也不留。
  GuideV3CardRefineStopped _stoppedAfterSend(
    GuideV3CardIdentity identity,
    String requestId,
  ) {
    _forgetPending(identity, requestId);
    _session.endSend(identity.ownerUserId);
    return const GuideV3CardRefineStopped(
      GuideV3CardRefineStop.accountChanged,
      message: GuideV3CardRefineTexts.stoppedAfterSend,
    );
  }

  /// 成功回應的用量：重播不改；原帳號、面板還在時照回應那一組更新；沒帶或面板已經不在改成「送出後更新」。
  void _endSendWithUsage(
    String owner,
    Map<String, dynamic> body,
    bool Function() isPanelOpen,
  ) {
    final usage = body['usage'];
    final telemetry = body['telemetry'];
    final replay = (usage is Map &&
            usage['quotaReason'] == 'optimize_message_idempotent_replay') ||
        (telemetry is Map && telemetry['idempotentReplay'] == true);
    if (replay) {
      _session.endSend(owner, unchanged: true);
      return;
    }
    if (!isPanelOpen() || usage is! Map) {
      _session.endSend(owner);
      return;
    }
    final pair = _allowancePair(usage);
    _session.endSend(owner, remaining: pair.$1, dayUtc: pair.$2);
  }

  Future<GuideV3CardRefineOutcome> _onRejected({
    required GuideV3CardIdentity identity,
    required String requestId,
    required bool resume,
    required GuideV3RefineHttpRejected rejected,
    required bool Function() isPanelOpen,
    required bool Function() stale,
  }) async {
    final owner = identity.ownerUserId;
    final code = rejected.code;
    final status = rejected.status;
    // 查回中、或這一次之前已經送出過（例如先逾時、重試才被擋）：原本那個 requestId 可能已經有結果。只有伺服器查過帳本
    // 與授權紀錄才回的答案（今天用完、確認已計次、對不上）算結案；其他拒絕只說明「這一次 HTTP 沒處理」，待確認留著
    // （程式主審第 1 輪 P1-2）。第一次送出就被擋：這個 requestId 只送過這一次，一定沒算，清掉。
    final earlierMayCount = resume || rejected.sentBefore;

    if (code == 'GUIDE_V3_REFINE_FREE_EXHAUSTED') {
      await _clearPendingQuietly(identity, requestId, stale: stale);
      // 照回應那一組更新（不硬改成 0）；沒帶就改成「送出後更新」。
      final pair = _allowancePair(rejected.body);
      if (isPanelOpen() && _currentUserId() == owner) {
        _session.endSend(owner, remaining: pair.$1, dayUtc: pair.$2);
      } else {
        _session.endSend(owner);
      }
      final remaining = pair.$1;
      if (remaining != null && remaining > 0) {
        return const GuideV3CardRefineStopped(
          GuideV3CardRefineStop.failed,
          message: GuideV3CardRefineTexts.lostLastFree,
        );
      }
      return const GuideV3CardRefineStopped(
        GuideV3CardRefineStop.freeExhausted,
        message: GuideV3CardRefineTexts.freeExhausted,
      );
    }
    if (code == 'GUIDE_V3_REFINE_CLAIM_ORPHANED') {
      await _clearPendingQuietly(identity, requestId, stale: stale);
      _session.endSend(owner);
      return const GuideV3CardRefineStopped(
        GuideV3CardRefineStop.confirmedCounted,
        message: GuideV3CardRefineTexts.confirmedCounted,
      );
    }
    if (code == 'OPTIMIZE_MESSAGE_REQUEST_REPLAY_MISMATCH') {
      // 帳本裡這個 requestId 已經有一筆、內容對不上：拿不回來。之前送出過（或查回）就是那一次已經算過。
      await _clearPendingQuietly(identity, requestId, stale: stale);
      _session.endSend(owner);
      return earlierMayCount
          ? const GuideV3CardRefineStopped(
              GuideV3CardRefineStop.confirmedCounted,
              message: GuideV3CardRefineTexts.confirmedCounted,
            )
          : const GuideV3CardRefineStopped(
              GuideV3CardRefineStop.failed,
              message: GuideV3CardRefineTexts.replayMismatch,
            );
    }

    if (!earlierMayCount) {
      await _clearPendingQuietly(identity, requestId, stale: stale);
    }
    _session.endSend(owner);
    if (code == 'ACCOUNT_MISMATCH') {
      return GuideV3CardRefineStopped(
        GuideV3CardRefineStop.accountChanged,
        message: earlierMayCount
            ? GuideV3CardRefineTexts.stoppedAfterSend
            : GuideV3CardRefineTexts.firstSendAccountMismatch,
      );
    }
    if (code == 'INVALID_EXPECTED_USER_ID' || status == 401) {
      return GuideV3CardRefineStopped(
        GuideV3CardRefineStop.relogin,
        message: earlierMayCount
            ? GuideV3CardRefineTexts.reloginMaybeCounted
            : GuideV3CardRefineTexts.relogin,
      );
    }
    switch (code) {
      case 'GUIDE_V3_REFINE_DISABLED':
        _session.disable();
        return const GuideV3CardRefineStopped(
          GuideV3CardRefineStop.disabled,
          message: GuideV3CardRefineTexts.disabled,
        );
      case 'INVALID_GUIDE_V3_CARD':
      case 'INVALID_GUIDE_V3_REFINE_REQUEST':
        return const GuideV3CardRefineStopped(
          GuideV3CardRefineStop.failed,
          message: GuideV3CardRefineTexts.disabled,
        );
      case 'CONTENT_TOO_LONG_FOR_ANALYSIS':
        return const GuideV3CardRefineStopped(
          GuideV3CardRefineStop.failed,
          message: GuideV3CardRefineTexts.tooLong,
        );
      case 'OPTIMIZE_MESSAGE_RESULT_INVALID':
        return const GuideV3CardRefineStopped(
          GuideV3CardRefineStop.failed,
          message: GuideV3CardRefineTexts.invalidResult,
        );
    }
    return const GuideV3CardRefineStopped(
      GuideV3CardRefineStop.failed,
      message: GuideV3CardRefineTexts.generic,
    );
  }

  Future<GuideV3CardRefineOutcome> _onUncertain({
    required String owner,
    required bool resume,
    required GuideV3RefineHttpUncertain uncertain,
  }) async {
    // 可能已計次：待確認留著（查回用）。
    _session.endSend(owner);
    if (uncertain.accountChanged) {
      return const GuideV3CardRefineStopped(
        GuideV3CardRefineStop.accountChanged,
        message: GuideV3CardRefineTexts.stoppedAfterSend,
      );
    }
    return GuideV3CardRefineStopped(
      GuideV3CardRefineStop.maybeCounted,
      message: resume && uncertain.lastCode == 'GUIDE_V3_REFINE_SETTLING'
          ? GuideV3CardRefineTexts.stillSettling
          : GuideV3CardRefineTexts.maybeCounted,
    );
  }

  Future<GuideV3CardRefineOutcome> _onNotSent({
    required GuideV3CardIdentity identity,
    required String requestId,
    required bool resume,
    required GuideV3RefineHttpNotSent notSent,
    required bool Function() stale,
  }) async {
    // 一次都沒送出：這一次一定沒算，數字不動。查回時待確認那一筆還沒有答案，留著，提示也不能說「不會用掉」
    // （程式主審第 2 輪 P2-2）。
    if (!resume) await _clearPendingQuietly(identity, requestId, stale: stale);
    _session.endSend(identity.ownerUserId, unchanged: true);
    return switch (notSent.code) {
      'ACCOUNT_CHANGED' => GuideV3CardRefineStopped(
          GuideV3CardRefineStop.accountChanged,
          message: resume
              ? GuideV3CardRefineTexts.notSentAccountChangedMaybeCounted
              : GuideV3CardRefineTexts.notSentAccountChanged,
        ),
      'UNAUTHORIZED' => GuideV3CardRefineStopped(
          GuideV3CardRefineStop.relogin,
          message: resume
              ? GuideV3CardRefineTexts.reloginMaybeCounted
              : GuideV3CardRefineTexts.relogin,
        ),
      'CANCELLED' =>
        const GuideV3CardRefineStopped(GuideV3CardRefineStop.cancelled),
      _ => const GuideV3CardRefineStopped(
          GuideV3CardRefineStop.failed,
          message: GuideV3CardRefineTexts.offline,
        ),
    };
  }

  /// 回應帶的那一組（剩餘次數＋伺服器的 UTC 日期）；兩個都在才算。
  static (int?, String?) _allowancePair(Map<dynamic, dynamic> source) {
    final remaining = source['refineFreeRemaining'];
    final day = source['refineFreeDayUtc'];
    if (remaining is! num ||
        remaining != remaining.roundToDouble() ||
        remaining < 0 ||
        day is! String) {
      return (null, null);
    }
    return (remaining.toInt(), day);
  }

  Future<GuideV3CardRefineRecord?> _loadQuietly(
    GuideV3CardIdentity identity,
  ) async {
    try {
      return await _records.load(identity);
    } catch (_) {
      return null;
    }
  }

  /// [stale]：送出的那一筆換了帳號或本機資料被清掉了，就不再碰盒子（清待確認也是寫入，會把清掉的紀錄寫回去）。
  Future<void> _clearPendingQuietly(
    GuideV3CardIdentity identity,
    String requestId, {
    bool Function()? stale,
  }) async {
    _forgetPending(identity, requestId);
    if (stale?.call() ?? false) return;
    try {
      await _records.clearPending(identity, requestId);
    } catch (_) {}
  }

  void _forgetPending(GuideV3CardIdentity identity, String requestId) {
    if (_pendingInMemory[identity.key]?.pending.requestId == requestId) {
      _pendingInMemory.remove(identity.key);
    }
  }

  /// 存進 Hive；寫不進去才記在記憶體（這次開 App 期間照樣能查回）。換了帳號或本機資料被清掉了就都不記。
  Future<void> _savePendingQuietly(
    GuideV3CardIdentity identity,
    GuideV3RefinePending pending, {
    required bool Function() stale,
  }) async {
    if (stale()) return;
    final epoch = _localDataEpoch();
    try {
      await _records.savePending(identity, pending);
      _pendingInMemory.remove(identity.key);
    } catch (_) {
      if (!stale()) {
        _pendingInMemory[identity.key] = (pending: pending, epoch: epoch);
      }
    }
  }

  /// Hive 那一份優先；Hive 沒有才看記憶體（只有 Hive 寫不進去的那一筆），一天後不算（程式主審第 1 輪 P2-2），本機
  /// 資料被清掉之後（世代變了）也不算（程式主審第 2 輪 P2-3）。
  GuideV3RefinePending? _pendingOf(
    GuideV3CardIdentity identity,
    GuideV3CardRefineRecord? record,
  ) {
    final stored = record?.pending;
    if (stored != null) return stored;
    final inMemory = _pendingInMemory[identity.key];
    if (inMemory == null) return null;
    if (inMemory.pending.expiredAt(_now()) ||
        inMemory.epoch != _localDataEpoch()) {
      _pendingInMemory.remove(identity.key);
      return null;
    }
    return inMemory.pending;
  }

  GuideV3CardRefineCardState _stateOf(
    GuideV3CardIdentity identity,
    GuideV3CardRefineRecord? record,
  ) {
    return GuideV3CardRefineCardState(
      used: record?.successCount ?? 0,
      exhausted: _session.isMarkedExhausted(identity.key) ||
          (record?.exhausted ?? false),
      pending: _pendingOf(identity, record),
      effectiveTask: record?.effectiveTask,
    );
  }
}
