import 'entities/practice_learning_mode.dart';
import 'entities/practice_profile.dart';

/// 練習室首局引導的規則（15A、15B、16、17、18 幕）。全是純函式與資料，不碰畫面、網路與儲存；
/// 帳號進度的來源是伺服器 `practice_guide`（`practice_guide_repository.dart`）。
///
/// 兩條狀態線互不依賴：
/// - 帳號能不能自選（[PracticeGuideProgress.hasSuccessfulChat]）只由第一則確認的 AI 回覆打開，
///   而且只影響之後新開的對話；已經開好的對話照建立時的鎖。
/// - 引導走到哪（[PracticeGuideProgress.setupStep] 與三個提醒的已看過）只影響畫面。
const int kPracticeGuideVersion = 1;

/// 首局固定的設定。
const kFirstSetupDifficulty = PracticeDifficultyPreference.normal;
const kFirstSetupLearningMode = PracticeLearningMode.beginner;

/// 第幾回合講解溫度計、第幾回合提醒 Hint（同一段對話累積）。
const int kPracticeGuideTemperatureTurn = 1;
const int kPracticeGuideHintTurn = 5;

/// 上線時就已經有成功回覆的帳號是舊戶，略過整套教學。
enum PracticeGuideCohort {
  newcomer('new'),
  legacy('legacy');

  const PracticeGuideCohort(this.wireName);

  final String wireName;
}

/// 資料卡兩步走到哪，只前進。
enum PracticeGuideSetupStep { setup, start, done }

/// 聊天室的三個提醒，各自記有沒有看過。
enum PracticeGuideCue { avatar, temperature, hint }

/// 畫面上的五幕。
enum PracticeGuideStep { setup, start, avatar, temperature, hint }

/// 帳號的引導進度。
class PracticeGuideProgress {
  const PracticeGuideProgress({
    required this.revision,
    required this.cohort,
    required this.setupStep,
    required this.hasSuccessfulChat,
    required this.hasUsedHint,
    required this.avatarSeen,
    required this.temperatureSeen,
    required this.hintSeen,
    this.lastDifficulty,
    this.lastMode,
  });

  /// 每一欄都要齊全而且認得，少一欄就回 null：讀不到就是讀不到，不補預設值當成首局。
  static PracticeGuideProgress? tryParse(Object? json) {
    if (json is! Map) return null;
    final revision = json['revision'];
    final cohort = _byName(
        PracticeGuideCohort.values, json['cohort'], (value) => value.wireName);
    final setupStep = _byName(PracticeGuideSetupStep.values, json['setupStep'],
        (value) => value.name);
    final hasSuccessfulChat = json['hasSuccessfulChat'];
    final hasUsedHint = json['hasUsedHint'];
    final avatarSeen = json['avatarSeen'];
    final temperatureSeen = json['temperatureSeen'];
    final hintSeen = json['hintSeen'];
    final lastDifficulty = _byName(PracticeDifficultyPreference.values,
        json['lastDifficulty'], (value) => value.name);
    final lastMode = _byName(PracticeLearningMode.values, json['lastMode'],
        (value) => value.wireName);
    if (json['guideVersion'] != kPracticeGuideVersion ||
        revision is! int ||
        cohort == null ||
        setupStep == null ||
        hasSuccessfulChat is! bool ||
        hasUsedHint is! bool ||
        avatarSeen is! bool ||
        temperatureSeen is! bool ||
        hintSeen is! bool ||
        (lastDifficulty == null && json['lastDifficulty'] != null) ||
        (lastMode == null && json['lastMode'] != null)) {
      return null;
    }
    return PracticeGuideProgress(
      revision: revision,
      cohort: cohort,
      setupStep: setupStep,
      hasSuccessfulChat: hasSuccessfulChat,
      hasUsedHint: hasUsedHint,
      avatarSeen: avatarSeen,
      temperatureSeen: temperatureSeen,
      hintSeen: hintSeen,
      lastDifficulty: lastDifficulty,
      lastMode: lastMode,
    );
  }

  static T? _byName<T extends Enum>(
    List<T> values,
    Object? name,
    String Function(T value) nameOf,
  ) {
    for (final value in values) {
      if (nameOf(value) == name) return value;
    }
    return null;
  }

  /// 伺服器每改一次加一；比手上舊的回應不能蓋掉新的。
  final int revision;
  final PracticeGuideCohort cohort;
  final PracticeGuideSetupStep setupStep;
  final bool hasSuccessfulChat;
  final bool hasUsedHint;
  final bool avatarSeen;
  final bool temperatureSeen;
  final bool hintSeen;

  /// 上次主動選的難度與模式，各記各的；null＝還沒主動選過。
  final PracticeDifficultyPreference? lastDifficulty;
  final PracticeLearningMode? lastMode;

  bool seen(PracticeGuideCue cue) => switch (cue) {
        PracticeGuideCue.avatar => avatarSeen,
        PracticeGuideCue.temperature => temperatureSeen,
        PracticeGuideCue.hint => hintSeen,
      };

  PracticeGuideProgress copyWith({
    PracticeGuideSetupStep? setupStep,
    bool? hasSuccessfulChat,
    bool? hasUsedHint,
    bool? avatarSeen,
    bool? temperatureSeen,
    bool? hintSeen,
    PracticeDifficultyPreference? lastDifficulty,
    PracticeLearningMode? lastMode,
  }) =>
      PracticeGuideProgress(
        revision: revision,
        cohort: cohort,
        setupStep: setupStep ?? this.setupStep,
        hasSuccessfulChat: hasSuccessfulChat ?? this.hasSuccessfulChat,
        hasUsedHint: hasUsedHint ?? this.hasUsedHint,
        avatarSeen: avatarSeen ?? this.avatarSeen,
        temperatureSeen: temperatureSeen ?? this.temperatureSeen,
        hintSeen: hintSeen ?? this.hintSeen,
        lastDifficulty: lastDifficulty ?? this.lastDifficulty,
        lastMode: lastMode ?? this.lastMode,
      );

  Map<String, Object?> toJson() => {
        'guideVersion': kPracticeGuideVersion,
        'revision': revision,
        'cohort': cohort.wireName,
        'setupStep': setupStep.name,
        'hasSuccessfulChat': hasSuccessfulChat,
        'hasUsedHint': hasUsedHint,
        'avatarSeen': avatarSeen,
        'temperatureSeen': temperatureSeen,
        'hintSeen': hintSeen,
        'lastDifficulty': lastDifficulty?.name,
        'lastMode': lastMode?.wireName,
      };

  @override
  bool operator ==(Object other) =>
      other is PracticeGuideProgress &&
      other.revision == revision &&
      other.cohort == cohort &&
      other.setupStep == setupStep &&
      other.hasSuccessfulChat == hasSuccessfulChat &&
      other.hasUsedHint == hasUsedHint &&
      other.avatarSeen == avatarSeen &&
      other.temperatureSeen == temperatureSeen &&
      other.hintSeen == hintSeen &&
      other.lastDifficulty == lastDifficulty &&
      other.lastMode == lastMode;

  @override
  int get hashCode => Object.hash(
      revision,
      cohort,
      setupStep,
      hasSuccessfulChat,
      hasUsedHint,
      avatarSeen,
      temperatureSeen,
      hintSeen,
      lastDifficulty,
      lastMode);

  @override
  String toString() => 'PracticeGuideProgress(${toJson()})';
}

/// 建局當下看到的帳號。
sealed class PracticeGuideAccount {
  const PracticeGuideAccount();
}

/// 上次問到時功能開著、帳號還沒解鎖，這次還在問：不能當成首局，也不能當成已解鎖。
class PracticeGuideAccountUnknown extends PracticeGuideAccount {
  const PracticeGuideAccountUnknown();
}

/// 伺服器沒有開這個功能，或沒辦法確認它開著（從沒問到過、這次問不到）：開局方式跟沒有引導時一樣。
class PracticeGuideAccountUnsupported extends PracticeGuideAccount {
  const PracticeGuideAccountUnsupported({this.unreachable = false});

  /// 以前問到時功能開著，只是這次問不到，不是伺服器說沒有這個功能。
  final bool unreachable;
}

class PracticeGuideAccountReady extends PracticeGuideAccount {
  const PracticeGuideAccountReady(this.progress);

  final PracticeGuideProgress progress;
}

/// 一段對話自己的設定：跟著這段對話走，續聊與還原都不看帳號現在的狀態。
class PracticeConversationSetup {
  const PracticeConversationSetup({
    required this.firstSetupLocked,
    required this.difficultyPreference,
    required this.difficulty,
    required this.learningMode,
    required this.completedTurns,
  });

  /// 首局鎖。null＝建立時沒有判定過（舊版留下來的，或伺服器沒有這個功能）。
  final bool? firstSetupLocked;
  final PracticeDifficultyPreference difficultyPreference;

  /// 已經解析好的難度（`random` 在建局時就抽好）。
  final String difficulty;
  final PracticeLearningMode learningMode;

  /// 這段對話完成幾回合（跨續聊累積）。null＝舊資料，不知道。
  final int? completedTurns;
}

enum PracticeOpenIntent {
  fresh,

  /// 剛照手上的進度開好，替這一段問的答案到了，或確定問不到。
  answered,
  restore,
  continued,
}

/// 開局或接回一段對話要用的設定；null＝帳號狀態還不知道，先不建（畫面留在準備中）。
///
/// [current]：接回與續聊時是那段對話原本的設定；開新的一段時是手上沿用的值，只有伺服器沒有這個
/// 功能、或舊戶沒主動選過時才用得到。[startedChatting]＝那段對話已經有訊息。
PracticeConversationSetup? decidePracticeOpening({
  required PracticeOpenIntent intent,
  required PracticeGuideAccount account,
  required PracticeConversationSetup current,
  required bool gameAllowed,
  required String Function(PracticeDifficultyPreference preference)
      resolveDifficulty,
  bool startedChatting = false,
}) {
  // 照手上的進度鎖成首局，答案說別台已經解鎖、功能關掉了、或怎麼問都問不到（別台可能已經解鎖）：剛開好、還沒
  // 送出過，照新的一段重定。
  final reopen = intent == PracticeOpenIntent.answered &&
      !startedChatting &&
      current.firstSetupLocked == true &&
      switch (account) {
        PracticeGuideAccountReady(:final progress) =>
          progress.hasSuccessfulChat,
        PracticeGuideAccountUnsupported() => true,
        PracticeGuideAccountUnknown() => false,
      };
  if (intent != PracticeOpenIntent.fresh && !reopen) {
    if (intent == PracticeOpenIntent.continued || startedChatting) {
      return current;
    }
    // 還沒開聊的草稿只有兩種要動：沒判定過、帳號確定還沒成功過的補成首局；鎖著、伺服器說功能關掉了的解開
    // （留在沒判定過，功能再開還會補回來）。其他一律照原樣。接回來的，只是問不到不解開：第一則可能已經入帳、只是沒收到
    // 回覆，伺服器記住了模式，改了再送會被擋（#271 主審第 1 輪 P2-1）。
    return switch ((account, current.firstSetupLocked)) {
      (PracticeGuideAccountUnknown(), null) => null,
      (PracticeGuideAccountReady(:final progress), null)
          when !progress.hasSuccessfulChat =>
        _firstSetup,
      (PracticeGuideAccountUnsupported(unreachable: false), true) =>
        PracticeConversationSetup(
          firstSetupLocked: null,
          difficultyPreference: current.difficultyPreference,
          difficulty: current.difficulty,
          learningMode: current.learningMode,
          completedTurns: current.completedTurns,
        ),
      _ => current,
    };
  }
  switch (account) {
    case PracticeGuideAccountUnknown():
      return null;
    case PracticeGuideAccountUnsupported():
      return PracticeConversationSetup(
        firstSetupLocked: null,
        difficultyPreference: current.difficultyPreference,
        difficulty: current.difficulty,
        learningMode: _allowed(current.learningMode, gameAllowed),
        completedTurns: 0,
      );
    case PracticeGuideAccountReady(:final progress):
      if (!progress.hasSuccessfulChat) return _firstSetup;
      final legacy = progress.cohort == PracticeGuideCohort.legacy;
      final chosen = progress.lastDifficulty;
      // 舊戶沒主動選過就沿用手上已解析的難度，不重抽。
      final keepCarried = chosen == null && legacy;
      final preference = chosen ??
          (legacy ? current.difficultyPreference : kFirstSetupDifficulty);
      return PracticeConversationSetup(
        firstSetupLocked: false,
        difficultyPreference: preference,
        difficulty:
            keepCarried ? current.difficulty : resolveDifficulty(preference),
        learningMode: _allowed(
          progress.lastMode ??
              (legacy ? current.learningMode : kFirstSetupLearningMode),
          gameAllowed,
        ),
        completedTurns: 0,
      );
  }
}

final _firstSetup = PracticeConversationSetup(
  firstSetupLocked: true,
  difficultyPreference: kFirstSetupDifficulty,
  difficulty: practiceDifficultyId(kFirstSetupDifficulty),
  learningMode: kFirstSetupLearningMode,
  completedTurns: 0,
);

/// 這位她沒開 Game 時暫時用新手；帳號記著的選擇不動。
PracticeLearningMode _allowed(PracticeLearningMode mode, bool gameAllowed) =>
    mode == PracticeLearningMode.game && !gameAllowed
        ? PracticeLearningMode.beginner
        : mode;

/// 收到一則確認的回覆之後，這段對話總共完成幾回合。序號重複或倒退不加；跳號照伺服器的數字補齊
/// （不會因此講解，見 [practiceCueAfterTurn]）。
int? practiceTurnsAfterReply({
  required int? completedTurns,
  required int previousAiCount,
  required int aiCount,
}) {
  if (completedTurns == null || aiCount <= previousAiCount) {
    return completedTurns;
  }
  return completedTurns + aiCount - previousAiCount;
}

/// 一則已經存好、而且還屬於現在這段對話的 AI 回覆。同一則只會有一個。
class PracticeTurnConfirmed {
  const PracticeTurnConfirmed({
    required this.sessionId,
    required this.threadId,
    required this.learningMode,
    required this.previousAiCount,
    required this.aiCount,
    required this.completedTurnsBefore,
    required this.completedTurns,
  });

  final String sessionId;
  final String threadId;
  final PracticeLearningMode learningMode;
  final int previousAiCount;
  final int aiCount;
  final int? completedTurnsBefore;
  final int? completedTurns;
}

/// 這一回合要講解哪一幕。[before] 是這則回覆之前的帳號進度：解鎖跟第 17 幕用同一個事件，先解鎖
/// 再判斷就會漏掉。
PracticeGuideCue? practiceCueAfterTurn(
  PracticeTurnConfirmed turn,
  PracticeGuideProgress before,
) {
  final completedBefore = turn.completedTurnsBefore;
  if (before.cohort == PracticeGuideCohort.legacy ||
      turn.learningMode != PracticeLearningMode.beginner ||
      completedBefore == null ||
      turn.aiCount != turn.previousAiCount + 1) {
    return null;
  }
  if (completedBefore + 1 == kPracticeGuideTemperatureTurn) {
    return before.hasSuccessfulChat || before.temperatureSeen
        ? null
        : PracticeGuideCue.temperature;
  }
  if (completedBefore + 1 == kPracticeGuideHintTurn) {
    return before.hintSeen || before.hasUsedHint ? null : PracticeGuideCue.hint;
  }
  return null;
}

/// 資料卡要走哪一步（15A、15B）；null＝不引導。已經走到 done 或帳號已解鎖就不再攔。
PracticeGuideStep? practiceSetupStep({
  required bool? firstSetupLocked,
  required PracticeGuideProgress? progress,
}) {
  if (firstSetupLocked != true ||
      progress == null ||
      progress.cohort == PracticeGuideCohort.legacy ||
      progress.hasSuccessfulChat) {
    return null;
  }
  return switch (progress.setupStep) {
    PracticeGuideSetupStep.setup => PracticeGuideStep.setup,
    PracticeGuideSetupStep.start => PracticeGuideStep.start,
    PracticeGuideSetupStep.done => null,
  };
}

/// 這次打開輸入畫面要不要指大頭貼（第 16 幕）：只有首局、還沒收到回覆、沒看過。
bool practiceAvatarCueDue({
  required bool? firstSetupLocked,
  required bool startedChatting,
  required PracticeGuideProgress? progress,
}) =>
    firstSetupLocked == true &&
    !startedChatting &&
    progress != null &&
    progress.cohort != PracticeGuideCohort.legacy &&
    !progress.hasSuccessfulChat &&
    !progress.avatarSeen;

/// 候選的提醒現在該怎麼辦。
enum PracticeCueFit {
  /// 可以顯示。
  show,

  /// 暫時被擋住（簡介、確認視窗、提示產生中、版面還沒好）：同一回合內先留著。
  wait,

  /// 過期了：放掉，沒顯示過的旗標照舊是沒看過。
  drop,
}

PracticeCueFit practiceCueFit({
  required bool sameConversationTurn,
  required bool userMovedOn,
  required bool ended,
  required bool blocked,
  required bool targetUsable,
  required bool foreground,
  bool targetBusy = false,
}) {
  if (!sameConversationTurn || userMovedOn || ended || blocked) {
    return PracticeCueFit.drop;
  }
  if (targetBusy || !foreground) return PracticeCueFit.wait;
  return targetUsable ? PracticeCueFit.show : PracticeCueFit.drop;
}
