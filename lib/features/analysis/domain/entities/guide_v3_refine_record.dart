/// 任務卡「再調一下」在本機記的東西（#128 規格 3.2、3.3）：卡片身分、產生一個版本的完整操作、送出後還沒拿到確定結果的
/// 那一次，以及一張卡的紀錄（已經成功的 requestId、現在的有效任務、待確認的那一次）。只存在本機加密的 Hive，一天後清掉，
/// 登出時清掉（`StorageService.clearGuideV3CardRefineRecords()`），刪帳號跟整個盒子一起清（`StorageService.clearAll()`）。
library;

import 'guide_v3_refine.dart';
import 'guide_v3_refine_context.dart';
import 'guide_v3_result.dart';

/// 每張卡最多成功調 3 次（Bruce 2026-11-27、Eric `1 可以`）。只在 App 擋；伺服器擋的是每天 10 次。
const kGuideV3CardRefineMaxRounds = 3;

/// 紀錄留多久：第一筆起 24 小時（跟微調草稿一樣只留一天）。
const kGuideV3CardRefineRecordTtl = Duration(hours: 24);

/// 卡片身分：帳號＋對話＋這一輪分析（伺服器給的 v3RunId，重開分析不會變）＋第幾張＋出卡時的任務（降級不改身分）。
class GuideV3CardIdentity {
  const GuideV3CardIdentity({
    required this.ownerUserId,
    required this.conversationId,
    required this.runId,
    required this.slot,
    required this.task,
  });

  final String ownerUserId;
  final String conversationId;
  final String runId;
  final int slot;
  final String task;

  /// 排隊的門與本機紀錄都用這把鑰匙。
  String get key => [ownerUserId, conversationId, runId, '$slot', task]
      .map((part) => part.replaceAll('|', '||'))
      .join('|');

  @override
  bool operator ==(Object other) =>
      other is GuideV3CardIdentity && other.key == key;

  @override
  int get hashCode => key.hashCode;
}

/// 產生一個版本的完整操作（#128 規格 2.9「再來一版要存完整的操作」）：起點、送出的指令、按的快捷指令（自己打字是 null）、
/// 當時的完整卡片規格（含有效任務）與錨點（這串微調最初的原句）。自動重試同一份內容同一個 requestId；「再來一版」同一份
/// 內容、新的 requestId。
class GuideV3RefineOperation {
  const GuideV3RefineOperation({
    required this.startText,
    required this.instruction,
    this.quick,
    required this.spec,
    required this.anchorText,
  });

  final String startText;
  final String instruction;
  final GuideV3RefineQuick? quick;
  final GuideV3RefineSpec spec;
  final String anchorText;

  /// 這一次有效的任務：成功的那一版記下它（降級之後接著調、採用、重開都照它）。
  String get resultEffectiveTask =>
      guideV3RefineCallTask(spec.effectiveTask, quick);

  Map<String, Object?> toJson() => {
        'startText': startText,
        'instruction': instruction,
        if (quick != null) 'quick': quick!.wire,
        'spec': spec.toJson(),
        'anchorText': anchorText,
      };

  static GuideV3RefineOperation? fromJson(Object? json) {
    if (json is! Map) return null;
    final startText = json['startText'];
    final instruction = json['instruction'];
    final anchorText = json['anchorText'];
    final rawQuick = json['quick'];
    final quick = GuideV3RefineQuick.fromWire(rawQuick);
    final spec = GuideV3RefineSpec.fromJson(json['spec']);
    if (startText is! String ||
        startText.trim().isEmpty ||
        instruction is! String ||
        instruction.trim().isEmpty ||
        anchorText is! String ||
        spec == null ||
        (rawQuick != null && quick == null)) {
      return null;
    }
    return GuideV3RefineOperation(
      startText: startText,
      instruction: instruction,
      quick: quick,
      spec: spec,
      anchorText: anchorText,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is GuideV3RefineOperation &&
      other.startText == startText &&
      other.instruction == instruction &&
      other.quick == quick &&
      other.spec == spec &&
      other.anchorText == anchorText;

  @override
  int get hashCode =>
      Object.hash(startText, instruction, quick, spec, anchorText);
}

/// 送出後還沒拿到確定結果的那一次（#128 規格 3.3「可能已計次」）：每一次送出前先存，拿到成功或「一定沒算」就清掉；
/// 只有「可能已計次」留著，讓使用者「查回上一次的結果」或「放棄，重新調」。查回用同一個 requestId、同一份操作、
/// 同一份背景資料（[context]，程式主審第 1 輪 P1-1）原樣重送。
class GuideV3RefinePending {
  const GuideV3RefinePending({
    required this.requestId,
    required this.operation,
    required this.context,
    required this.sentAt,
  });

  final String requestId;
  final GuideV3RefineOperation operation;

  /// 當時送出的背景資料（對話、情境、摘要、風格、名稱）。
  final GuideV3RefineContext context;
  final DateTime sentAt;

  /// 一天後跟整份紀錄一樣不算了。
  bool expiredAt(DateTime now) =>
      now.toUtc().difference(sentAt) >= kGuideV3CardRefineRecordTtl;

  Map<String, Object?> toJson() => {
        'requestId': requestId,
        'operation': operation.toJson(),
        'context': context.toJson(),
        'sentAt': sentAt.toUtc().toIso8601String(),
      };

  static GuideV3RefinePending? fromJson(Object? json) {
    if (json is! Map) return null;
    final requestId = json['requestId'];
    final operation = GuideV3RefineOperation.fromJson(json['operation']);
    final context = GuideV3RefineContext.fromJson(json['context']);
    final sentAt = DateTime.tryParse(json['sentAt']?.toString() ?? '');
    if (requestId is! String ||
        requestId.isEmpty ||
        operation == null ||
        context == null ||
        sentAt == null) {
      return null;
    }
    return GuideV3RefinePending(
      requestId: requestId,
      operation: operation,
      context: context,
      sentAt: sentAt.toUtc(),
    );
  }
}

/// 一張卡在本機的紀錄。
class GuideV3CardRefineRecord {
  const GuideV3CardRefineRecord({
    required this.createdAt,
    this.succeeded = const [],
    this.effectiveTask,
    this.pending,
  });

  /// 第一次寫進來的時間；24 小時後整份清掉（計數、有效任務、待確認一起）。
  final DateTime createdAt;

  /// 已經成功的 requestId（用 requestId 去重：同一個 requestId 的重試、重播、還原只算一次）。
  final List<String> succeeded;

  /// 這張卡現在的有效任務（按「用這一版」寫入那一版的；沒有就照出卡的任務）。
  final String? effectiveTask;

  final GuideV3RefinePending? pending;

  int get successCount => succeeded.length;

  bool get exhausted => succeeded.length >= kGuideV3CardRefineMaxRounds;

  bool expiredAt(DateTime now) =>
      now.toUtc().difference(createdAt) >= kGuideV3CardRefineRecordTtl;

  /// 記一次成功。[keepPending]：結果還沒存下來，待確認換成這一筆、跟計數一起留著（不先清再補）；沒給就清掉同一個
  /// requestId 的待確認。
  GuideV3CardRefineRecord withSuccess(
    String requestId, {
    GuideV3RefinePending? keepPending,
  }) =>
      GuideV3CardRefineRecord(
        createdAt: createdAt,
        succeeded: succeeded.contains(requestId)
            ? succeeded
            : [...succeeded, requestId],
        effectiveTask: effectiveTask,
        pending:
            keepPending ?? (pending?.requestId == requestId ? null : pending),
      );

  GuideV3CardRefineRecord withEffectiveTask(String value) =>
      GuideV3CardRefineRecord(
        createdAt: createdAt,
        succeeded: succeeded,
        effectiveTask: value,
        pending: pending,
      );

  GuideV3CardRefineRecord withPending(GuideV3RefinePending? value) =>
      GuideV3CardRefineRecord(
        createdAt: createdAt,
        succeeded: succeeded,
        effectiveTask: effectiveTask,
        pending: value,
      );

  Map<String, Object?> toJson() => {
        'createdAt': createdAt.toUtc().toIso8601String(),
        'succeeded': succeeded,
        if (effectiveTask != null) 'effectiveTask': effectiveTask,
        if (pending != null) 'pending': pending!.toJson(),
      };

  static GuideV3CardRefineRecord? fromJson(Object? json) {
    if (json is! Map) return null;
    final createdAt = DateTime.tryParse(json['createdAt']?.toString() ?? '');
    final rawSucceeded = json['succeeded'];
    final effectiveTask = json['effectiveTask'];
    if (createdAt == null ||
        rawSucceeded is! List ||
        rawSucceeded.any((id) => id is! String) ||
        (effectiveTask != null && effectiveTask is! String)) {
      return null;
    }
    final rawPending = json['pending'];
    return GuideV3CardRefineRecord(
      createdAt: createdAt.toUtc(),
      succeeded: List.unmodifiable(rawSucceeded.cast<String>()),
      effectiveTask: effectiveTask as String?,
      // 待確認那一份讀不出來就當沒有（只是給「查回」用的方便），計數照留。
      pending:
          rawPending == null ? null : GuideV3RefinePending.fromJson(rawPending),
    );
  }
}
