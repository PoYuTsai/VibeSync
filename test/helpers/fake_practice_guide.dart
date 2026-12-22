import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart' show Override;
import 'package:vibesync/features/practice_chat/data/providers/practice_chat_providers.dart';
import 'package:vibesync/features/practice_chat/data/providers/practice_guide_providers.dart';
import 'package:vibesync/features/practice_chat/data/repositories/practice_guide_repository.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_chat_api_service.dart';
import 'package:vibesync/features/practice_chat/data/services/practice_data_gate.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_learning_mode.dart';
import 'package:vibesync/features/practice_chat/domain/entities/practice_profile.dart';
import 'package:vibesync/features/practice_chat/domain/practice_guide_policy.dart';

/// `practice_guide` 的假伺服器：不打網路，規則照 `20261222120000_practice_guide_progress.sql`。一個帳號一列，
/// 多台裝置（[deviceOf] 各拿一份）共用同一列，成功回覆與用過 Hint 只看伺服器自己的證據（[chatted]、[hinted]）。
class FakePracticeGuideServer {
  FakePracticeGuideServer({DateTime Function()? now})
      : _now = now ?? DateTime.now;

  final DateTime Function() _now;

  /// 有成功回覆、用過正式 Hint 的帳號。
  final Set<String> chatted = {};
  final Set<String> hinted = {};

  /// false＝功能沒開：每個請求都回「沒有這個功能」。
  bool supported = true;

  /// 連不上。
  bool offline = false;

  /// 每個請求進來時先等它（讓測試卡住某一個請求）。
  Future<void> Function(String request)? hold;

  /// 收到的請求，例如 `sync`、`claim avatar`。
  final List<String> requests = [];

  final Map<String, PracticeGuideProgress> _rows = {};
  final Map<(String, PracticeGuideCue), _Lease> _leases = {};
  int _tokens = 0;

  /// 帳號那一列；還沒建過是 null。
  PracticeGuideProgress? row(String ownerId) => _rows[ownerId];

  /// 直接放一列（測試準備資料用）。
  void seed(
    String ownerId, {
    PracticeGuideCohort cohort = PracticeGuideCohort.newcomer,
    PracticeGuideSetupStep setupStep = PracticeGuideSetupStep.setup,
    bool chatted = false,
    bool usedHint = false,
    bool avatarSeen = false,
    bool temperatureSeen = false,
    bool hintSeen = false,
    PracticeDifficultyPreference? lastDifficulty,
    PracticeLearningMode? lastMode,
  }) {
    if (chatted) this.chatted.add(ownerId);
    if (usedHint) hinted.add(ownerId);
    _rows[ownerId] = PracticeGuideProgress(
      revision: 1,
      cohort: cohort,
      setupStep: setupStep,
      hasSuccessfulChat: chatted,
      hasUsedHint: usedHint,
      avatarSeen: avatarSeen,
      temperatureSeen: temperatureSeen,
      hintSeen: hintSeen,
      lastDifficulty: lastDifficulty,
      lastMode: lastMode,
    );
  }

  /// 上線前就聊過的帳號：略過整套教學、可以自選。
  void seedLegacy(String ownerId) => seed(
        ownerId,
        cohort: PracticeGuideCohort.legacy,
        chatted: true,
      );

  PracticeGuideRepository deviceOf(String ownerId) =>
      _FakeGuideRepository(this, ownerId);

  /// 讓 `practiceGuideProvider` 改問這個假伺服器；帳號是資料關卡的主人，送出前照樣過 [PracticeRequestGuard]。
  List<Override> overrides({PracticeGuideStore? store}) => [
        practiceGuideRepositoryFactoryProvider.overrideWithValue(
          (ownerId, guard) => _FakeGuideRepository(this, ownerId, guard: guard),
        ),
        practiceGuideStoreProvider
            .overrideWithValue(store ?? InMemoryPracticeGuideStore()),
      ];

  PracticeGuideProgress _update(
    String ownerId,
    PracticeGuideProgress Function(PracticeGuideProgress row) change,
  ) {
    final current = _rows[ownerId]!;
    final next = change(current);
    return _rows[ownerId] = PracticeGuideProgress(
      revision: current.revision + 1,
      cohort: next.cohort,
      setupStep: next.setupStep,
      hasSuccessfulChat: next.hasSuccessfulChat,
      hasUsedHint: next.hasUsedHint,
      avatarSeen: next.avatarSeen,
      temperatureSeen: next.temperatureSeen,
      hintSeen: next.hintSeen,
      lastDifficulty: next.lastDifficulty,
      lastMode: next.lastMode,
    );
  }

  /// 每個動作的第一步：沒有列就建、把證據併進來。
  PracticeGuideProgress _lock(String ownerId) {
    final hasChat = chatted.contains(ownerId);
    final hasHint = hinted.contains(ownerId);
    final row = _rows[ownerId] ??= PracticeGuideProgress(
      revision: 1,
      cohort:
          hasChat ? PracticeGuideCohort.legacy : PracticeGuideCohort.newcomer,
      setupStep: PracticeGuideSetupStep.setup,
      hasSuccessfulChat: hasChat,
      hasUsedHint: hasHint,
      avatarSeen: false,
      temperatureSeen: false,
      hintSeen: false,
    );
    if ((hasChat && !row.hasSuccessfulChat) || (hasHint && !row.hasUsedHint)) {
      return _update(
        ownerId,
        (row) => row.copyWith(
          hasSuccessfulChat: row.hasSuccessfulChat || hasChat,
          hasUsedHint: row.hasUsedHint || hasHint,
        ),
      );
    }
    return row;
  }
}

class _Lease {
  const _Lease(this.requestId, this.token, this.expiresAt);

  final String requestId;
  final String token;
  final DateTime expiresAt;
}

class _FakeGuideRepository implements PracticeGuideRepository {
  _FakeGuideRepository(this._server, this._ownerId, {this.guard});

  final FakePracticeGuideServer _server;
  final String _ownerId;
  final PracticeRequestGuard? guard;

  Future<PracticeGuideReply> _send(
    String request,
    PracticeGuideReply Function(PracticeGuideProgress row) run,
  ) async {
    guard?.check();
    _server.requests.add(request);
    await _server.hold?.call(request);
    if (_server.offline) throw PracticeApiException('offline', status: 503);
    if (!_server.supported) return const PracticeGuideUnsupported();
    return run(_server._lock(_ownerId));
  }

  @override
  Future<PracticeGuideReply> sync() => _send('sync', PracticeGuideAnswer.new);

  @override
  Future<PracticeGuideReply> advance(PracticeGuideSetupStep step) => _send(
        'advance ${step.name}',
        (row) => PracticeGuideAnswer(
          step.index > row.setupStep.index
              ? _server._update(
                  _ownerId, (row) => row.copyWith(setupStep: step))
              : row,
        ),
      );

  @override
  Future<PracticeGuideReply> savePreference({
    required int expectedRevision,
    PracticeDifficultyPreference? difficulty,
    PracticeLearningMode? mode,
  }) =>
      _send(
        [
          'preference',
          if (difficulty != null) difficulty.name,
          if (mode != null) mode.name,
        ].join(' '),
        (row) {
          if (!row.hasSuccessfulChat) {
            return PracticeGuideAnswer(
              row,
              outcome: PracticeGuideOutcome.preferenceLocked,
            );
          }
          if (row.revision != expectedRevision) {
            return PracticeGuideAnswer(
              row,
              outcome: PracticeGuideOutcome.revisionConflict,
            );
          }
          final next = row.copyWith(lastDifficulty: difficulty, lastMode: mode);
          return PracticeGuideAnswer(
            next == row ? row : _server._update(_ownerId, (_) => next),
          );
        },
      );

  @override
  Future<PracticeGuideReply> claim(
    PracticeGuideCue cue, {
    required String requestId,
  }) =>
      _send('claim ${cue.name}', (row) {
        if (row.cohort == PracticeGuideCohort.legacy ||
            row.seen(cue) ||
            (cue == PracticeGuideCue.avatar && row.hasSuccessfulChat) ||
            (cue == PracticeGuideCue.hint && row.hasUsedHint)) {
          return PracticeGuideAnswer(row);
        }
        final now = _server._now();
        final key = (_ownerId, cue);
        var lease = _server._leases[key];
        if (lease != null && lease.expiresAt.isAfter(now)) {
          if (lease.requestId != requestId) return PracticeGuideAnswer(row);
        } else {
          lease = _Lease(
            requestId,
            'token-${++_server._tokens}',
            now.add(const Duration(seconds: 30)),
          );
          _server._leases[key] = lease;
        }
        return PracticeGuideAnswer(row, claimToken: lease.token);
      });

  @override
  Future<PracticeGuideReply> ack(
    PracticeGuideCue cue, {
    required String claimToken,
  }) =>
      _send('ack ${cue.name}', (row) {
        if (!_takeLease(cue, claimToken)) return PracticeGuideAnswer(row);
        return PracticeGuideAnswer(_server._update(
          _ownerId,
          (row) => switch (cue) {
            PracticeGuideCue.avatar => row.copyWith(avatarSeen: true),
            PracticeGuideCue.temperature => row.copyWith(temperatureSeen: true),
            PracticeGuideCue.hint => row.copyWith(hintSeen: true),
          },
        ));
      });

  @override
  Future<PracticeGuideReply> release(
    PracticeGuideCue cue, {
    required String claimToken,
  }) =>
      _send('release ${cue.name}', (row) {
        _takeLease(cue, claimToken);
        return PracticeGuideAnswer(row);
      });

  bool _takeLease(PracticeGuideCue cue, String token) {
    final key = (_ownerId, cue);
    if (_server._leases[key]?.token != token) return false;
    _server._leases.remove(key);
    return true;
  }
}

/// 測別的功能時用：[owners] 都已經聊成功過，不走第一局的固定設定與引導。登入的人跟著 [gate] 的主人。
List<Override> unlockedPracticeAccounts(
  PracticeDataGateHandle gate,
  List<String> owners,
) {
  final server = FakePracticeGuideServer();
  owners.forEach(server.seedLegacy);
  return [
    practiceSessionCredentialsProvider.overrideWithValue(
      () => PracticeSessionCredentials(
        userId: gate.access.ownerId!,
        accessToken: 'test-token',
      ),
    ),
    ...server.overrides(),
  ];
}

/// 假的練習室資料關卡：測試直接切換狀態，每切一次世代加一並通知（跟真的關卡一樣）。
class FakePracticeDataGate implements PracticeDataGateHandle {
  FakePracticeDataGate({required String owner})
      : _access = PracticeDataAccess(
          status: PracticeDataStatus.ready,
          ownerId: owner,
          generation: 1,
        );

  PracticeDataAccess _access;
  final _changes = StreamController<PracticeDataAccess>.broadcast();

  @override
  PracticeDataAccess get access => _access;

  @override
  Stream<PracticeDataAccess> get changes => _changes.stream;

  @override
  String? currentUserId() => _access.ownerId;

  @override
  Future<void> retry() async {}

  @override
  Future<void> waitUntilSettled() async {}

  void set(PracticeDataStatus status, {String? owner}) {
    _access = PracticeDataAccess(
      status: status,
      ownerId: owner,
      generation: _access.generation + 1,
    );
    _changes.add(_access);
  }

  Future<void> close() => _changes.close();
}
