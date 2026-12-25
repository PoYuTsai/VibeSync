import 'dart:convert';

import 'package:flutter/foundation.dart' show immutable;
import 'package:hive_ce/hive_ce.dart';

import '../../domain/entities/practice_learning_mode.dart';
import '../../domain/entities/practice_profile.dart';
import '../../domain/practice_guide_policy.dart';
import '../services/practice_chat_api_service.dart';
import 'practice_local_data_fence.dart';

/// 進度請求的 timeout：純資料庫讀寫，沒有模型呼叫（loading 下 await 網路一律 .timeout 的鐵則）。
const Duration kPracticeGuideRequestTimeout = Duration(seconds: 15);

/// 首局引導進度在伺服器上的那一份（`practice_guide`）。連不上、讀不到都丟例外。測試換成假的就不打網路。
abstract class PracticeGuideRepository {
  Future<PracticeGuideReply> sync();

  Future<PracticeGuideReply> advance(PracticeGuideSetupStep step);

  Future<PracticeGuideReply> savePreference({
    required int expectedRevision,
    PracticeDifficultyPreference? difficulty,
    PracticeLearningMode? mode,
  });

  Future<PracticeGuideReply> claim(
    PracticeGuideCue cue, {
    required String requestId,
  });

  Future<PracticeGuideReply> ack(
    PracticeGuideCue cue, {
    required String claimToken,
  });

  Future<PracticeGuideReply> release(
    PracticeGuideCue cue, {
    required String claimToken,
  });
}

class ApiPracticeGuideRepository implements PracticeGuideRepository {
  ApiPracticeGuideRepository(this._api);

  final PracticeChatApiService _api;

  Future<PracticeGuideReply> _send(
    String action, [
    Map<String, Object> fields = const {},
  ]) =>
      _api.practiceGuide(action, fields).timeout(kPracticeGuideRequestTimeout);

  @override
  Future<PracticeGuideReply> sync() => _send('sync');

  @override
  Future<PracticeGuideReply> advance(PracticeGuideSetupStep step) =>
      _send('advance', {'step': step.name});

  @override
  Future<PracticeGuideReply> savePreference({
    required int expectedRevision,
    PracticeDifficultyPreference? difficulty,
    PracticeLearningMode? mode,
  }) =>
      _send('preference', {
        'expectedRevision': expectedRevision,
        if (difficulty != null) 'difficulty': difficulty.name,
        if (mode != null) 'practiceMode': mode.wireName,
      });

  @override
  Future<PracticeGuideReply> claim(
    PracticeGuideCue cue, {
    required String requestId,
  }) =>
      _send('claim', {'cue': cue.name, 'requestId': requestId});

  @override
  Future<PracticeGuideReply> ack(
    PracticeGuideCue cue, {
    required String claimToken,
  }) =>
      _send('ack', {'cue': cue.name, 'claimToken': claimToken});

  @override
  Future<PracticeGuideReply> release(
    PracticeGuideCue cue, {
    required String claimToken,
  }) =>
      _send('release', {'cue': cue.name, 'claimToken': claimToken});
}

/// 權杖該換新時，最多等換新的結果多久；等不到就當這一次沒送出去。
const Duration kPracticeGuideTokenRenewalWait = Duration(seconds: 10);

/// 每個請求送出前，登入權杖該換新的就先等換新的結果（[_renewal] 回 null＝不用換，照原樣馬上送）：換好了才交給
/// [_inner]，它送出前再核對一次帳號、拿當下的權杖；換不到、等太久都不送，丟 [PracticeRequestNotSentException]。
///
/// 帶舊權杖去一定被拒絕，換不到、被登出之後更不該送。要不要送看的是換新的結果，不是「手機時鐘說過期了」：手機時間
/// 不準時，剛換到的權杖在手機上也算過期，伺服器照自己的時鐘會收。
class TokenRenewedPracticeGuideRepository implements PracticeGuideRepository {
  TokenRenewedPracticeGuideRepository(this._inner, this._renewal);

  final PracticeGuideRepository _inner;
  final Future<void>? Function() _renewal;

  Future<PracticeGuideReply> _send(Future<PracticeGuideReply> Function() send) {
    final renewing = _renewal();
    return renewing == null ? send() : _sendAfter(renewing, send);
  }

  Future<PracticeGuideReply> _sendAfter(
    Future<void> renewing,
    Future<PracticeGuideReply> Function() send,
  ) async {
    try {
      await renewing.timeout(kPracticeGuideTokenRenewalWait);
    } catch (_) {
      throw const PracticeRequestNotSentException('token_not_renewed');
    }
    return send();
  }

  @override
  Future<PracticeGuideReply> sync() => _send(_inner.sync);

  @override
  Future<PracticeGuideReply> advance(PracticeGuideSetupStep step) =>
      _send(() => _inner.advance(step));

  @override
  Future<PracticeGuideReply> savePreference({
    required int expectedRevision,
    PracticeDifficultyPreference? difficulty,
    PracticeLearningMode? mode,
  }) =>
      _send(
        () => _inner.savePreference(
          expectedRevision: expectedRevision,
          difficulty: difficulty,
          mode: mode,
        ),
      );

  @override
  Future<PracticeGuideReply> claim(
    PracticeGuideCue cue, {
    required String requestId,
  }) =>
      _send(() => _inner.claim(cue, requestId: requestId));

  @override
  Future<PracticeGuideReply> ack(
    PracticeGuideCue cue, {
    required String claimToken,
  }) =>
      _send(() => _inner.ack(cue, claimToken: claimToken));

  @override
  Future<PracticeGuideReply> release(
    PracticeGuideCue cue, {
    required String claimToken,
  }) =>
      _send(() => _inner.release(cue, claimToken: claimToken));
}

/// 還沒送到伺服器的一次主動選擇。
@immutable
class PracticeGuideChoice<T extends Enum> {
  const PracticeGuideChoice(
    this.value, {
    required this.base,
    this.fresh = false,
  });

  final T value;

  /// 選的當下伺服器記著的值：拖到之後才補送時，伺服器那邊已經不是它，就代表別台後來改過，這一筆過期。
  final T? base;

  /// 剛在這台選的、還沒送失敗過：不管伺服器現在記著什麼都以它為準。不存進手機。
  final bool fresh;

  /// 送失敗了，留到之後再補。
  PracticeGuideChoice<T> delayed() => PracticeGuideChoice(value, base: base);
}

/// 手機上替一個帳號記的引導進度：伺服器最後給的那一份，加上這台已經發生、伺服器可能還沒記到的事（只會往前，
/// 或是還沒送到的主動選擇）。不存對話內容。
@immutable
class PracticeGuideRecord {
  const PracticeGuideRecord({
    required this.ownerId,
    this.server,
    this.unsupported = false,
    this.setupStep = PracticeGuideSetupStep.setup,
    this.hasSuccessfulChat = false,
    this.hasUsedHint = false,
    this.shownCues = const {},
    this.chosenDifficulty,
    this.chosenMode,
  });

  final String ownerId;
  final PracticeGuideProgress? server;

  /// 上一次問的時候，伺服器沒有這個功能。
  final bool unsupported;
  final PracticeGuideSetupStep setupStep;
  final bool hasSuccessfulChat;
  final bool hasUsedHint;

  /// 這台顯示過的提醒 → 還沒跟伺服器確認的顯示權；null＝不用再確認。
  final Map<PracticeGuideCue, String?> shownCues;
  final PracticeGuideChoice<PracticeDifficultyPreference>? chosenDifficulty;
  final PracticeGuideChoice<PracticeLearningMode>? chosenMode;

  /// 開局與畫面用的進度。null＝還沒確認伺服器開著這個功能：從沒給過進度，或上次說沒有。
  PracticeGuideProgress? get progress {
    final server = this.server;
    if (server == null || unsupported) return null;
    bool seen(PracticeGuideCue cue) =>
        server.seen(cue) || shownCues.containsKey(cue);
    return server.copyWith(
      setupStep: setupStep.index > server.setupStep.index ? setupStep : null,
      hasSuccessfulChat: server.hasSuccessfulChat || hasSuccessfulChat,
      hasUsedHint: server.hasUsedHint || hasUsedHint,
      avatarSeen: seen(PracticeGuideCue.avatar),
      temperatureSeen: seen(PracticeGuideCue.temperature),
      hintSeen: seen(PracticeGuideCue.hint),
      lastDifficulty: chosenDifficulty?.value,
      lastMode: chosenMode?.value,
    );
  }

  static const _keep = Object();

  PracticeGuideRecord copyWith({
    PracticeGuideProgress? server,
    bool? unsupported,
    PracticeGuideSetupStep? setupStep,
    bool? hasSuccessfulChat,
    bool? hasUsedHint,
    Map<PracticeGuideCue, String?>? shownCues,
    Object? chosenDifficulty = _keep,
    Object? chosenMode = _keep,
  }) =>
      PracticeGuideRecord(
        ownerId: ownerId,
        server: server ?? this.server,
        unsupported: unsupported ?? this.unsupported,
        setupStep: setupStep ?? this.setupStep,
        hasSuccessfulChat: hasSuccessfulChat ?? this.hasSuccessfulChat,
        hasUsedHint: hasUsedHint ?? this.hasUsedHint,
        shownCues: shownCues ?? this.shownCues,
        chosenDifficulty: identical(chosenDifficulty, _keep)
            ? this.chosenDifficulty
            : chosenDifficulty
                as PracticeGuideChoice<PracticeDifficultyPreference>?,
        chosenMode: identical(chosenMode, _keep)
            ? this.chosenMode
            : chosenMode as PracticeGuideChoice<PracticeLearningMode>?,
      );

  Map<String, Object?> toJson() => {
        'ownerId': ownerId,
        if (server != null) 'server': server!.toJson(),
        if (unsupported) 'unsupported': true,
        'setupStep': setupStep.name,
        if (hasSuccessfulChat) 'hasSuccessfulChat': true,
        if (hasUsedHint) 'hasUsedHint': true,
        if (shownCues.isNotEmpty)
          'shownCues': {
            for (final entry in shownCues.entries) entry.key.name: entry.value,
          },
        if (chosenDifficulty != null)
          'chosenDifficulty': {
            'value': chosenDifficulty!.value.name,
            'base': chosenDifficulty!.base?.name,
          },
        if (chosenMode != null)
          'chosenMode': {
            'value': chosenMode!.value.name,
            'base': chosenMode!.base?.name,
          },
      };

  /// 讀不懂就回 null，當作手機上沒有記錄，重新跟伺服器拿。
  static PracticeGuideRecord? fromJson(Object? json) {
    if (json is! Map) return null;
    final ownerId = json['ownerId'];
    if (ownerId is! String || ownerId.isEmpty) return null;
    final server = json['server'];
    final shown = json['shownCues'];
    return PracticeGuideRecord(
      ownerId: ownerId,
      server: PracticeGuideProgress.tryParse(server),
      unsupported: json['unsupported'] == true,
      setupStep: PracticeGuideSetupStep.values.asNameMap()[json['setupStep']] ??
          PracticeGuideSetupStep.setup,
      hasSuccessfulChat: json['hasSuccessfulChat'] == true,
      hasUsedHint: json['hasUsedHint'] == true,
      shownCues: {
        if (shown is Map)
          for (final cue in PracticeGuideCue.values)
            if (shown.containsKey(cue.name))
              cue: shown[cue.name] is String ? shown[cue.name] as String : null,
      },
      chosenDifficulty: _choice(
        json['chosenDifficulty'],
        PracticeDifficultyPreference.values,
      ),
      chosenMode: _choice(json['chosenMode'], PracticeLearningMode.values),
    );
  }

  static PracticeGuideChoice<T>? _choice<T extends Enum>(
    Object? json,
    List<T> values,
  ) {
    if (json is! Map) return null;
    final names = values.asNameMap();
    final value = names[json['value']];
    return value == null
        ? null
        : PracticeGuideChoice(value, base: names[json['base']]);
  }
}

/// [PracticeGuideRecord] 的手機存放處：一次只有一個帳號的一份。讀寫都防呆，存不進去只是少了這一份保險
/// （下次跟伺服器重拿），不能擋住聊天。
abstract class PracticeGuideStore {
  /// 不是 [ownerId] 的那一份當作沒有。
  PracticeGuideRecord? load(String ownerId);

  Future<void> save(PracticeGuideRecord record);
}

class InMemoryPracticeGuideStore implements PracticeGuideStore {
  PracticeGuideRecord? _record;

  @override
  PracticeGuideRecord? load(String ownerId) =>
      _record?.ownerId == ownerId ? _record : null;

  @override
  Future<void> save(PracticeGuideRecord record) async => _record = record;
}

/// JSON 存進加密的 settings box（同翻牌草稿，不新增 Hive typeId）。登出、換帳號、刪帳號時跟其他練習室資料一起清
/// （`StorageService.clearPracticeRoomState`）。
class HivePracticeGuideStore implements PracticeGuideStore {
  HivePracticeGuideStore(this._openBox);

  static const String storageKey = 'practice_guide_progress';

  final Box Function() _openBox;

  @override
  PracticeGuideRecord? load(String ownerId) {
    try {
      final raw = _openBox().get(storageKey);
      if (raw is! String) return null;
      final record = PracticeGuideRecord.fromJson(jsonDecode(raw));
      return record?.ownerId == ownerId ? record : null;
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> save(PracticeGuideRecord record) async {
    try {
      await _openBox().put(storageKey, jsonEncode(record.toJson()));
    } catch (_) {
      // 見 [PracticeGuideStore]。
    }
  }
}

/// 帳號換過、練習室資料清過之後：讀回空的，寫入略過。
class FencedPracticeGuideStore implements PracticeGuideStore {
  FencedPracticeGuideStore(this._inner, this._fence);

  final PracticeGuideStore _inner;
  final PracticeLocalDataFence _fence;

  @override
  PracticeGuideRecord? load(String ownerId) =>
      _fence.isStale ? null : _inner.load(ownerId);

  @override
  Future<void> save(PracticeGuideRecord record) async {
    if (_fence.isStale) return;
    await _inner.save(record);
  }
}
