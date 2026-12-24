import 'package:hive_ce/hive_ce.dart';

import 'practice_hint.dart';
import 'practice_message.dart';

part 'practice_session.g.dart';

/// 一場 AI 實戰練習。最近 5 場 local-only 加密保存。
@HiveType(typeId: 23)
class PracticeSession {
  @HiveField(0)
  final String id;

  @HiveField(1)
  final DateTime createdAt;

  @HiveField(2)
  final List<PracticeMessage> messages;

  /// 本場已收到的 AI 回覆數（上限 20）。
  @HiveField(3)
  final int aiReplyCount;

  // ── 教練拆解卡（練完才有；同場不另扣額度）──
  @HiveField(4)
  final String? debriefSummary;

  @HiveField(5)
  final List<String> debriefStrengths;

  @HiveField(6)
  final List<String> debriefWatchouts;

  @HiveField(7)
  final String? debriefSuggestedLine;

  @HiveField(8)
  final String? debriefVibe;

  // ── 本場角色＋難度（Batch 2 起新增；舊場為 null → 兜底 slow_worker + normal）──
  @HiveField(9)
  final String? personaId;

  @HiveField(10)
  final String? personaLabel;

  @HiveField(11)
  final String? difficulty;

  @HiveField(12)
  final String? difficultyLabel;

  // ── 續玩同一位（Batch 4 起新增）──
  /// 跨輪穩定的「同一位對象」識別。舊場為 null → 消費端兜底用 [id] 當 thread。
  @HiveField(13)
  final String? visiblePracticeThreadId;

  /// 同一位的第幾輪（1 起算，上限 3）。舊場為 null → 消費端兜底 1。
  /// 必須可空：舊 adapter 無 field 14，反序列化得 null，`as int` 會 crash。
  @HiveField(14)
  final int? roundIndex;

  /// 本場對象在 catalog 的 profileId（practice_girl_NNN）。display/persona
  /// 等其餘欄位由 client catalog 依此 id 解析，故只持久化這一個 id。舊場為 null
  /// → 消費端兜底成預設對象。
  @HiveField(15)
  final String? profileId;

  @HiveField(16)
  final String? practiceMode;

  @HiveField(17)
  final int? temperatureScore;

  @HiveField(18)
  final int? hintUsedCount;

  @HiveField(19)
  final int? familiarityScore;

  @HiveField(20)
  final String? relationshipStageLabel;

  @HiveField(21)
  final String? debriefDateChance;

  @HiveField(22)
  final String? debriefDateChanceReason;

  @HiveField(23)
  final String? debriefNextInviteMove;

  @HiveField(24)
  final String? debriefGamePhaseReached;

  @HiveField(25)
  final String? debriefGameMissedVariable;

  @HiveField(26)
  final String? debriefGameFailureState;

  @HiveField(27)
  final String? debriefGameNextFirstLine;

  @HiveField(28)
  final String? debriefGameInviteDirection;

  /// Nullable for old builds. A completed session remains completed even when
  /// its old Debrief is no longer safe to display.
  @HiveField(29)
  final String? debriefQualitySchemaVersion;

  /// 使用者按「完成」明確收尾。拆解卡可能因守門／斷網永遠產不出來，
  /// 「結束了沒」不能只看 hasDebrief，否則這局會被無限接回。
  @HiveField(30)
  final bool closed;

  // ── 首局引導（練習室首局引導起新增）──
  /// 這段對話開局時是不是鎖成「一般＋新手」。跟著對話走，帳號之後解鎖也不改。
  /// 舊場為 null＝沒有判定過，不當成首局。
  @HiveField(31)
  final bool? firstSetupLocked;

  /// 同一段對話（[visiblePracticeThreadId]）累積完成的回合，續聊換場也接著算。
  /// 舊場為 null＝不知道。
  @HiveField(32)
  final int? threadCompletedTurns;

  /// 開局時選的難度（`random` 記的是「隨機」，抽到什麼在 [difficulty]）。舊場為 null。
  @HiveField(33)
  final String? difficultyPreferenceName;

  const PracticeSession({
    required this.id,
    required this.createdAt,
    this.messages = const [],
    this.aiReplyCount = 0,
    this.debriefSummary,
    this.debriefStrengths = const [],
    this.debriefWatchouts = const [],
    this.debriefSuggestedLine,
    this.debriefVibe,
    this.personaId,
    this.personaLabel,
    this.difficulty,
    this.difficultyLabel,
    this.visiblePracticeThreadId,
    this.roundIndex,
    this.profileId,
    this.practiceMode,
    this.temperatureScore,
    this.hintUsedCount,
    this.familiarityScore,
    this.relationshipStageLabel,
    this.debriefDateChance,
    this.debriefDateChanceReason,
    this.debriefNextInviteMove,
    this.debriefGamePhaseReached,
    this.debriefGameMissedVariable,
    this.debriefGameFailureState,
    this.debriefGameNextFirstLine,
    this.debriefGameInviteDirection,
    this.debriefQualitySchemaVersion,
    this.closed = false,
    this.firstSetupLocked,
    this.threadCompletedTurns,
    this.difficultyPreferenceName,
  });

  bool get hasDebrief => debriefSummary != null;

  /// 還在進行中（可續玩／可被練習室接回）。已拆解或已按「完成」都算結束。
  bool get isOpen => !hasDebrief && !closed;

  bool get hasRestorableDebrief =>
      hasDebrief &&
      debriefQualitySchemaVersion == kPracticeDebriefQualitySchemaVersion;

  PracticeSession copyWith({
    String? id,
    List<PracticeMessage>? messages,
    int? aiReplyCount,
    String? debriefSummary,
    List<String>? debriefStrengths,
    List<String>? debriefWatchouts,
    String? debriefSuggestedLine,
    String? debriefVibe,
    String? personaId,
    String? personaLabel,
    String? difficulty,
    String? difficultyLabel,
    String? visiblePracticeThreadId,
    int? roundIndex,
    String? profileId,
    String? practiceMode,
    int? temperatureScore,
    int? hintUsedCount,
    int? familiarityScore,
    String? relationshipStageLabel,
    String? debriefDateChance,
    String? debriefDateChanceReason,
    String? debriefNextInviteMove,
    String? debriefGamePhaseReached,
    String? debriefGameMissedVariable,
    String? debriefGameFailureState,
    String? debriefGameNextFirstLine,
    String? debriefGameInviteDirection,
    String? debriefQualitySchemaVersion,
    bool? closed,
    bool? firstSetupLocked,
    int? threadCompletedTurns,
    String? difficultyPreferenceName,
  }) {
    return PracticeSession(
      id: id ?? this.id,
      createdAt: createdAt,
      messages: messages ?? this.messages,
      aiReplyCount: aiReplyCount ?? this.aiReplyCount,
      debriefSummary: debriefSummary ?? this.debriefSummary,
      debriefStrengths: debriefStrengths ?? this.debriefStrengths,
      debriefWatchouts: debriefWatchouts ?? this.debriefWatchouts,
      debriefSuggestedLine: debriefSuggestedLine ?? this.debriefSuggestedLine,
      debriefVibe: debriefVibe ?? this.debriefVibe,
      personaId: personaId ?? this.personaId,
      personaLabel: personaLabel ?? this.personaLabel,
      difficulty: difficulty ?? this.difficulty,
      difficultyLabel: difficultyLabel ?? this.difficultyLabel,
      visiblePracticeThreadId:
          visiblePracticeThreadId ?? this.visiblePracticeThreadId,
      roundIndex: roundIndex ?? this.roundIndex,
      profileId: profileId ?? this.profileId,
      practiceMode: practiceMode ?? this.practiceMode,
      temperatureScore: temperatureScore ?? this.temperatureScore,
      hintUsedCount: hintUsedCount ?? this.hintUsedCount,
      familiarityScore: familiarityScore ?? this.familiarityScore,
      relationshipStageLabel:
          relationshipStageLabel ?? this.relationshipStageLabel,
      debriefDateChance: debriefDateChance ?? this.debriefDateChance,
      debriefDateChanceReason:
          debriefDateChanceReason ?? this.debriefDateChanceReason,
      debriefNextInviteMove:
          debriefNextInviteMove ?? this.debriefNextInviteMove,
      debriefGamePhaseReached:
          debriefGamePhaseReached ?? this.debriefGamePhaseReached,
      debriefGameMissedVariable:
          debriefGameMissedVariable ?? this.debriefGameMissedVariable,
      debriefGameFailureState:
          debriefGameFailureState ?? this.debriefGameFailureState,
      debriefGameNextFirstLine:
          debriefGameNextFirstLine ?? this.debriefGameNextFirstLine,
      debriefGameInviteDirection:
          debriefGameInviteDirection ?? this.debriefGameInviteDirection,
      debriefQualitySchemaVersion:
          debriefQualitySchemaVersion ?? this.debriefQualitySchemaVersion,
      closed: closed ?? this.closed,
      firstSetupLocked: firstSetupLocked ?? this.firstSetupLocked,
      threadCompletedTurns: threadCompletedTurns ?? this.threadCompletedTurns,
      difficultyPreferenceName:
          difficultyPreferenceName ?? this.difficultyPreferenceName,
    );
  }
}
