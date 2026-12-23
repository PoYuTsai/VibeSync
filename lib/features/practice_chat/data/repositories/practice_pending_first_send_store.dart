import 'dart:convert';

import 'package:hive_ce/hive_ce.dart';

import '../../domain/entities/practice_learning_mode.dart';
import '../../domain/entities/practice_profile.dart';
import '../../domain/practice_guide_policy.dart';

/// 第一則已經送出、還沒收到她回覆的一場：編號和當時的設定（#269 第 1 項）。不存訊息內容。
///
/// 伺服器照場次編號扣額度，同一個編號只扣一次（免費試玩只算一場）。她還沒回之前，這一場不在「最近練習」裡，
/// 手機上沒有別的紀錄：回覆沒收到就離開、或重開 App，要靠這一筆回到同一場，再送才不會多扣。
class PracticePendingFirstSend {
  const PracticePendingFirstSend({
    required this.sessionId,
    required this.visiblePracticeThreadId,
    required this.profileId,
    required this.difficulty,
    required this.difficultyPreference,
    required this.learningModes,
    required this.firstSetupLocked,
  });

  /// 伺服器收的編號最長幾個字（`validate.ts`）。
  static const int _maxSessionIdLength = 64;
  static const int _maxThreadIdLength = 128;

  final String sessionId;

  /// 續聊同一位時是原本那段對話的編號；新的一場就是 [sessionId]。
  final String visiblePracticeThreadId;
  final String profileId;
  final String difficulty;
  final PracticeDifficultyPreference difficultyPreference;

  /// 第一則試過的模式，最近的在前面，至少一種。伺服器在第一則入帳時就把模式定下來，再送要用同一種；換過模式、又都
  /// 沒收到回覆，不知道入帳的是哪一種，就從最近的試起（[withoutMode]）。
  final List<PracticeLearningMode> learningModes;

  /// 這一場是不是鎖成首局的「一般＋新手」。
  final bool firstSetupLocked;

  /// 續聊同一位的那一輪（伺服器也這樣分）。
  bool get isContinuation => visiblePracticeThreadId != sessionId;

  /// 新的一場送出第一則時的設定。
  PracticeConversationSetup get setup => PracticeConversationSetup(
        firstSetupLocked: firstSetupLocked,
        difficultyPreference: difficultyPreference,
        difficulty: difficulty,
        learningMode: learningModes.first,
        completedTurns: 0,
      );

  /// 伺服器說入帳的不是 [mode]：下次改用前一種試過的。沒有別種了回 null。
  PracticePendingFirstSend? withoutMode(PracticeLearningMode mode) {
    final others = [
      for (final tried in learningModes)
        if (tried != mode) tried
    ];
    return others.isEmpty
        ? null
        : PracticePendingFirstSend(
            sessionId: sessionId,
            visiblePracticeThreadId: visiblePracticeThreadId,
            profileId: profileId,
            difficulty: difficulty,
            difficultyPreference: difficultyPreference,
            learningModes: others,
            firstSetupLocked: firstSetupLocked,
          );
  }

  Map<String, dynamic> toJson() => {
        'sessionId': sessionId,
        'visiblePracticeThreadId': visiblePracticeThreadId,
        'profileId': profileId,
        'difficulty': difficulty,
        'difficultyPreference': difficultyPreference.name,
        'learningModes': [for (final mode in learningModes) mode.wireName],
        'firstSetupLocked': firstSetupLocked,
      };

  /// 欄位缺漏／型別不對、編號伺服器不收，回 null（當不存在），絕不丟例外。
  static PracticePendingFirstSend? fromJson(dynamic json) {
    if (json
        case {
          'sessionId': final String sessionId,
          'visiblePracticeThreadId': final String visiblePracticeThreadId,
          'profileId': final String profileId,
          'difficulty': final String difficulty,
          'difficultyPreference': final String difficultyPreference,
          'learningModes': [final String latestMode, ...final earlierModes],
          'firstSetupLocked': final bool firstSetupLocked,
        }
        when sessionId.isNotEmpty &&
            sessionId.length <= _maxSessionIdLength &&
            visiblePracticeThreadId.isNotEmpty &&
            visiblePracticeThreadId.length <= _maxThreadIdLength) {
      return PracticePendingFirstSend(
        sessionId: sessionId,
        visiblePracticeThreadId: visiblePracticeThreadId,
        profileId: profileId,
        difficulty: difficulty,
        difficultyPreference: PracticeDifficultyPreference.values
                .asNameMap()[difficultyPreference] ??
            PracticeDifficultyPreference.normal,
        learningModes: [
          for (final mode in [latestMode, ...earlierModes.whereType<String>()])
            PracticeLearningMode.fromWire(mode)
        ],
        firstSetupLocked: firstSetupLocked,
      );
    }
    return null;
  }
}

/// [PracticePendingFirstSend] 的本地存取。讀寫都不丟例外：存不進去只是少了這層保險，不能擋住送訊息。
abstract class PracticePendingFirstSendStore {
  /// 最多記幾場，超過就丟最舊的。
  static const int maxSessions = 20;

  /// 還沒收到回覆的場次，最近送出的在前面。沒有或讀不到回空的。
  List<PracticePendingFirstSend> load();

  /// 記下這一場；同一場再送就更新，換到最前面。
  Future<void> save(PracticePendingFirstSend pending);

  /// 這一場收到回覆、或伺服器不讓它繼續了。
  Future<void> clearFor(String sessionId);
}

/// 測試／無持久化情境用的記憶體版本。
class InMemoryPracticePendingFirstSendStore
    implements PracticePendingFirstSendStore {
  List<PracticePendingFirstSend> _pending = const [];

  @override
  List<PracticePendingFirstSend> load() => _pending;

  @override
  Future<void> save(PracticePendingFirstSend pending) async =>
      _pending = _withLatest(_pending, pending);

  @override
  Future<void> clearFor(String sessionId) async =>
      _pending = _without(_pending, sessionId);
}

/// 網頁版用的：不記，也就不沿用，再送跟原本一樣是新的一場。存檔（含翻牌草稿）是所有分頁共用的，兩個分頁拿到同一個
/// 編號會互相蓋掉對話，要有跨分頁的檢查才能做。
class NoopPracticePendingFirstSendStore
    implements PracticePendingFirstSendStore {
  const NoopPracticePendingFirstSendStore();

  @override
  List<PracticePendingFirstSend> load() => const [];

  @override
  Future<void> save(PracticePendingFirstSend pending) async {}

  @override
  Future<void> clearFor(String sessionId) async {}
}

/// 正式版本：JSON 存進既有的加密 settings box（同 HivePracticePendingDrawStore，不新增 Hive typeId）。
///
/// Hive 的 put 在呼叫當下就改好記憶體裡的值，所以「讀、改、寫」中間插不進別的寫入。
///
/// 每一筆都記著是哪個帳號的，只讀得到 [ownerId] 自己的：登出會清掉整份，但退回還不認得這份的舊版登出就清不到。別人的
/// 下次寫入時丟掉。
class HivePracticePendingFirstSendStore
    implements PracticePendingFirstSendStore {
  HivePracticePendingFirstSendStore(this._openBox, {required this.ownerId});

  final Box Function() _openBox;
  final String? ownerId;

  static const String storageKey = 'practice_pending_first_sends';
  static const String _ownerKey = 'owner';

  @override
  List<PracticePendingFirstSend> load() {
    try {
      final raw = _openBox().get(storageKey);
      if (raw is! String) return const [];
      final decoded = jsonDecode(raw);
      if (decoded is! List) return const [];
      return decoded
          .where((item) => item is Map && item[_ownerKey] == ownerId)
          .map(PracticePendingFirstSend.fromJson)
          .nonNulls
          .toList(growable: false);
    } catch (_) {
      return const [];
    }
  }

  @override
  Future<void> save(PracticePendingFirstSend pending) =>
      _write(_withLatest(load(), pending));

  @override
  Future<void> clearFor(String sessionId) async {
    final pending = load();
    final rest = _without(pending, sessionId);
    if (rest.length < pending.length) await _write(rest);
  }

  Future<void> _write(List<PracticePendingFirstSend> pending) async {
    try {
      final box = _openBox();
      if (pending.isEmpty) {
        await box.delete(storageKey);
      } else {
        await box.put(
          storageKey,
          jsonEncode([
            for (final item in pending) {...item.toJson(), _ownerKey: ownerId},
          ]),
        );
      }
    } catch (_) {
      // 同 [PracticePendingFirstSendStore]：寫不進去不擋送訊息。
    }
  }
}

List<PracticePendingFirstSend> _withLatest(
  List<PracticePendingFirstSend> pending,
  PracticePendingFirstSend latest,
) =>
    [latest, ..._without(pending, latest.sessionId)]
        .take(PracticePendingFirstSendStore.maxSessions)
        .toList(growable: false);

List<PracticePendingFirstSend> _without(
  List<PracticePendingFirstSend> pending,
  String sessionId,
) =>
    pending
        .where((item) => item.sessionId != sessionId)
        .toList(growable: false);
