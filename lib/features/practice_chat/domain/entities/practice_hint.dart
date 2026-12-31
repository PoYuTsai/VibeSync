enum PracticeHintReplyType { warmUp, steady }

/// The only Hint payload version that is safe to persist and restore locally.
const String kPracticeHintQualitySchemaVersion = 'semantic-quality-v2';

/// The only Debrief payload version that is safe to persist and restore.
const String kPracticeDebriefQualitySchemaVersion = 'semantic-quality-v2';

/// The coaching decision behind a generated Hint.
///
/// This is deliberately structured so the later Debrief can evaluate the
/// same move instead of trying to infer a fresh strategy from the visible
/// sentence alone. All fields remain optional for rollout compatibility with
/// older Edge responses.
class PracticeHintDecision {
  final String? phase;
  final String? targetVariable;
  final String? move;
  final String? rationale;
  final String? inviteRoute;

  const PracticeHintDecision({
    this.phase,
    this.targetVariable,
    this.move,
    this.rationale,
    this.inviteRoute,
  });

  bool get isEmpty =>
      _isBlank(phase) &&
      _isBlank(targetVariable) &&
      _isBlank(move) &&
      _isBlank(rationale) &&
      _isBlank(inviteRoute);

  bool get isComplete =>
      !_isBlank(phase) &&
      !_isBlank(targetVariable) &&
      !_isBlank(move) &&
      !_isBlank(rationale) &&
      !_isBlank(inviteRoute);

  Map<String, dynamic> toJson() => {
        if (!_isBlank(phase)) 'phase': phase!.trim(),
        if (!_isBlank(targetVariable)) 'targetVariable': targetVariable!.trim(),
        if (!_isBlank(move)) 'move': move!.trim(),
        if (!_isBlank(rationale)) 'rationale': rationale!.trim(),
        if (!_isBlank(inviteRoute)) 'inviteRoute': inviteRoute!.trim(),
      };

  static PracticeHintDecision? fromJson(dynamic raw) {
    if (raw is! Map) return null;
    final decision = PracticeHintDecision(
      phase: _stringOrNull(raw['phase']),
      targetVariable: _stringOrNull(raw['targetVariable']),
      move: _stringOrNull(raw['move']),
      rationale: _stringOrNull(raw['rationale']),
      inviteRoute: _stringOrNull(raw['inviteRoute']),
    );
    return decision.isEmpty ? null : decision;
  }

  static bool _isBlank(String? value) => value == null || value.trim().isEmpty;

  static String? _stringOrNull(dynamic value) {
    if (value is! String) return null;
    final trimmed = value.trim();
    return trimmed.isEmpty ? null : trimmed;
  }
}

class PracticeHintReply {
  final PracticeHintReplyType type;
  final String label;
  final String text;
  final String? hintRequestId;
  final PracticeHintDecision? decision;

  const PracticeHintReply({
    required this.type,
    required this.label,
    required this.text,
    this.hintRequestId,
    this.decision,
  });

  Map<String, dynamic> toJson() => {
        'type': switch (type) {
          PracticeHintReplyType.warmUp => 'warm_up',
          PracticeHintReplyType.steady => 'steady',
        },
        'label': label.trim(),
        'text': text.trim(),
        if (_nonEmptyString(hintRequestId) case final requestId?)
          'hintRequestId': requestId,
        if (decision != null && !decision!.isEmpty)
          'decision': decision!.toJson(),
      };

  static PracticeHintReply? fromJson(dynamic raw) {
    if (raw is! Map) return null;
    final type = switch (raw['type']) {
      'warm_up' => PracticeHintReplyType.warmUp,
      'steady' => PracticeHintReplyType.steady,
      _ => null,
    };
    final label = _nonEmptyString(raw['label']);
    final text = _nonEmptyString(raw['text']);
    if (type == null || label == null || text == null) return null;
    return PracticeHintReply(
      type: type,
      label: label,
      text: text,
      hintRequestId: _nonEmptyString(raw['hintRequestId']),
      decision: PracticeHintDecision.fromJson(raw['decision']),
    );
  }
}

/// 回應的 `noPasteableKind` 只認這一個值（伺服器 `hint.ts` 的 `noPasteableKind?: "guidance"`）：
/// 她還想聊，只是這次沒有適合直接送出的句子，只給一句方向。
const String kPracticeHintGuidanceOnly = 'guidance';

/// 把回應或本機存檔裡的 `noPasteableKind` 收成認得的值。
///
/// 只有「沒有可貼句、有說明、值剛好是 [kPracticeHintGuidanceOnly]」才算；缺少、別的字、
/// 別的型別、或還有可貼句時一律回 null＝照原本的畫面（要求停止聯絡的保護畫面，或一般提示）。
String? practiceHintNoPasteableKind(
  dynamic raw, {
  required bool hasReplies,
  required bool hasReason,
}) =>
    !hasReplies && hasReason && raw == kPracticeHintGuidanceOnly
        ? kPracticeHintGuidanceOnly
        : null;

class PracticeHintResult {
  /// 可直接貼上的兩個選項。她已封鎖／明確要求停止聯絡時為空，此時
  /// [noPasteableReason] 必有值——「本輪沒有可貼句」是合法結果不是失敗
  /// （2026-08-06；先前硬性要求兩句，導致她封鎖的局必然 503）。
  final List<PracticeHintReply> replies;
  final String coaching;

  /// 非空＝本輪不給可貼句，這是原因說明。UI 要用小字呈現，避免被誤複製。
  final String? noPasteableReason;

  /// 沒有可貼句的種類。[kPracticeHintGuidanceOnly]＝她還想聊，只給一句方向；null＝照原本的
  /// 畫面（她要求停止聯絡）。舊伺服器與舊存檔沒有這一格。畫面請看 [isGuidanceOnly]。
  final String? noPasteableKind;
  final int costDeducted;
  final int hintUsedCount;
  final int? monthlyRemaining;
  final int? dailyRemaining;
  final String? qualitySchemaVersion;

  const PracticeHintResult({
    required this.replies,
    required this.coaching,
    this.noPasteableReason,
    this.noPasteableKind,
    required this.costDeducted,
    required this.hintUsedCount,
    this.monthlyRemaining,
    this.dailyRemaining,
    this.qualitySchemaVersion,
  });

  /// 本輪有沒有可以直接貼出去的選項。
  bool get hasPasteableReplies => replies.isNotEmpty;

  /// 沒有可貼句，但她還想聊：畫面只給一句方向，不勸他收手。三個條件都要成立——還有可貼句、
  /// 沒有說明、或種類不是 [kPracticeHintGuidanceOnly]，都不算。
  bool get isGuidanceOnly =>
      replies.isEmpty &&
      (noPasteableReason?.trim().isNotEmpty ?? false) &&
      noPasteableKind == kPracticeHintGuidanceOnly;

  bool get hasCurrentQualitySchema =>
      qualitySchemaVersion == kPracticeHintQualitySchemaVersion;

  /// JSON representation for the encrypted local replay snapshot.
  ///
  /// Only an already validated successful result reaches this serializer.
  /// Persisting every reply's decision and request id keeps Hint -> Debrief
  /// lineage intact across provider/app rebuilds without a Hive migration.
  Map<String, dynamic> toJson() => {
        'replies':
            replies.map((reply) => reply.toJson()).toList(growable: false),
        'coaching': coaching.trim(),
        if (noPasteableReason != null)
          'noPasteableReason': noPasteableReason!.trim(),
        // 只在真的是「只給方向」時才寫；其他情況存檔跟以前逐鍵相同。
        if (isGuidanceOnly) 'noPasteableKind': kPracticeHintGuidanceOnly,
        'costDeducted': costDeducted,
        'hintUsedCount': hintUsedCount,
        if (monthlyRemaining != null) 'monthlyRemaining': monthlyRemaining,
        if (dailyRemaining != null) 'dailyRemaining': dailyRemaining,
        if (qualitySchemaVersion != null)
          'qualitySchemaVersion': qualitySchemaVersion,
      };

  static PracticeHintResult? fromJson(dynamic raw) {
    if (raw is! Map) return null;
    final rawReplies = raw['replies'];
    final coaching = _nonEmptyString(raw['coaching']);
    final noPasteableReason = _nonEmptyString(raw['noPasteableReason']);
    final costDeducted = raw['costDeducted'];
    final hintUsedCount = raw['hintUsedCount'];
    final qualitySchemaVersion = _nonEmptyString(raw['qualitySchemaVersion']);
    // 兩句是常態；例外有二：「本輪沒有可貼句」（必須有原因說明——空 replies 又
    // 沒有原因＝靜默給空畫面，一律判失敗），以及 salvage 去重後只剩一句
    //（2026-08-06 W3：一句仍是可用建議，不該因為數量不是 2 就整份丟掉）。
    final repliesCountIsValid = rawReplies is List &&
        (noPasteableReason != null
            ? rawReplies.isEmpty
            : rawReplies.length == 1 || rawReplies.length == 2);
    if (!repliesCountIsValid ||
        coaching == null ||
        costDeducted is! int ||
        costDeducted < 0 ||
        hintUsedCount is! int ||
        hintUsedCount < 0) {
      return null;
    }
    final replies = rawReplies
        .map(PracticeHintReply.fromJson)
        .whereType<PracticeHintReply>()
        .toList(growable: false);
    if (replies.length != rawReplies.length) return null;
    final monthlyRemaining = _nonNegativeIntOrNull(raw['monthlyRemaining']);
    final dailyRemaining = _nonNegativeIntOrNull(raw['dailyRemaining']);
    if ((raw.containsKey('monthlyRemaining') && monthlyRemaining == null) ||
        (raw.containsKey('dailyRemaining') && dailyRemaining == null) ||
        (raw.containsKey('qualitySchemaVersion') &&
            qualitySchemaVersion == null)) {
      return null;
    }
    return PracticeHintResult(
      replies: replies,
      coaching: coaching,
      noPasteableReason: noPasteableReason,
      // 舊存檔沒有這一格＝不是只有方向；壞值也當作沒有，不讓整份存檔讀不回來。
      noPasteableKind: practiceHintNoPasteableKind(
        raw['noPasteableKind'],
        hasReplies: replies.isNotEmpty,
        hasReason: noPasteableReason != null,
      ),
      costDeducted: costDeducted,
      hintUsedCount: hintUsedCount,
      monthlyRemaining: monthlyRemaining,
      dailyRemaining: dailyRemaining,
      qualitySchemaVersion: qualitySchemaVersion,
    );
  }
}

String? _nonEmptyString(dynamic raw) {
  if (raw is! String) return null;
  final trimmed = raw.trim();
  return trimmed.isEmpty ? null : trimmed;
}

int? _nonNegativeIntOrNull(dynamic raw) {
  if (raw == null) return null;
  return raw is int && raw >= 0 ? raw : null;
}
