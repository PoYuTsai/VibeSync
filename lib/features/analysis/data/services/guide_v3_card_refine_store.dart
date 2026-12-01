import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:hive_ce/hive_ce.dart';

import '../../application/ports/guide_v3_card_refine_port.dart';
import '../../domain/entities/guide_v3_refine_record.dart';

/// 鑰匙只放卡片身分的雜湊，不放帳號、對話或卡片的字。
String guideV3CardRefineStorageKey(GuideV3CardIdentity identity) =>
    '${HiveGuideV3CardRefineStore.storageKeyPrefix}'
    '${sha256.convert(utf8.encode(identity.key))}';

/// 存在既有的 AES-256 加密 settings box（跟微調草稿同一個盒子、另一種鍵）。登出時清掉
/// （`StorageService.clearGuideV3CardRefineRecords()`，由 `GuideV3CardRefineSignOutCleanup` 聽 signedOut 觸發），
/// 刪帳號跟整個盒子一起清（`StorageService.clearAll()`）。讀不出來、帳號對不上或過期就當沒有並清掉：這是體驗上的
/// 上限，不是安全邊界（伺服器擋每天 10 次）。
class HiveGuideV3CardRefineStore implements GuideV3CardRefinePort {
  HiveGuideV3CardRefineStore(this._openBox, {DateTime Function()? now})
      : _now = now ?? DateTime.now;

  final Box Function() _openBox;
  final DateTime Function() _now;

  static const storageKeyPrefix = 'guide_v3_card_refine:v1:';

  @override
  Future<GuideV3CardRefineRecord?> load(GuideV3CardIdentity identity) async {
    final box = _openBox();
    final key = guideV3CardRefineStorageKey(identity);
    final record = _decode(box.get(key), identity);
    if (record == null || record.expiredAt(_now())) {
      if (box.containsKey(key)) await box.delete(key);
      return null;
    }
    return record;
  }

  @override
  Future<void> recordSuccess(
    GuideV3CardIdentity identity,
    String requestId, {
    GuideV3RefinePending? keepPending,
  }) =>
      _update(
        identity,
        (record) => record.withSuccess(requestId, keepPending: keepPending),
      );

  @override
  Future<void> setEffectiveTask(
    GuideV3CardIdentity identity,
    String effectiveTask,
  ) =>
      _update(identity, (record) => record.withEffectiveTask(effectiveTask));

  @override
  Future<void> savePending(
    GuideV3CardIdentity identity,
    GuideV3RefinePending pending,
  ) =>
      _update(identity, (record) => record.withPending(pending));

  @override
  Future<void> clearPending(
    GuideV3CardIdentity identity,
    String requestId,
  ) async {
    final current = _currentForWrite(identity);
    if (current?.pending?.requestId != requestId) return;
    await _put(identity, current!.withPending(null));
  }

  /// 寫入：從呼叫到進盒子中間沒有 await（讀現在那一份也是同步的）。協調器在呼叫前核對「帳號沒換、本機資料沒被
  /// 清掉」，清理（登出、刪帳號）又是一開始就換世代（`StorageService.localDataEpoch`），所以清理開始之後不會有
  /// 舊工作的寫入落地（程式主審第 2 輪 P2-3）。
  Future<void> _update(
    GuideV3CardIdentity identity,
    GuideV3CardRefineRecord Function(GuideV3CardRefineRecord record) change,
  ) async {
    final current = _currentForWrite(identity) ??
        GuideV3CardRefineRecord(createdAt: _now().toUtc());
    await _put(identity, change(current));
    await _purgeExpired(_openBox());
  }

  /// 寫入用的同步讀：讀不出來、帳號對不上或過期就當沒有（新的一份直接蓋過去，不用先刪）。
  GuideV3CardRefineRecord? _currentForWrite(GuideV3CardIdentity identity) {
    final record = _decode(
      _openBox().get(guideV3CardRefineStorageKey(identity)),
      identity,
    );
    if (record == null || record.expiredAt(_now())) return null;
    return record;
  }

  Future<void> _put(
    GuideV3CardIdentity identity,
    GuideV3CardRefineRecord record,
  ) {
    return _openBox().put(
      guideV3CardRefineStorageKey(identity),
      jsonEncode({'owner': identity.ownerUserId, 'record': record.toJson()}),
    );
  }

  /// 每次寫入順手掃掉過期的紀錄，免得每調一張新卡就永久多一把鑰匙。
  Future<void> _purgeExpired(Box box) async {
    final now = _now();
    final expired = <dynamic>[];
    for (final key in box.keys) {
      if (key is! String || !key.startsWith(storageKeyPrefix)) continue;
      final record = _decode(box.get(key), null);
      if (record == null || record.expiredAt(now)) expired.add(key);
    }
    for (final key in expired) {
      await box.delete(key);
    }
  }

  static GuideV3CardRefineRecord? _decode(
    dynamic raw,
    GuideV3CardIdentity? identity,
  ) {
    if (raw is! String) return null;
    try {
      final json = jsonDecode(raw);
      if (json is! Map) return null;
      if (identity != null && json['owner'] != identity.ownerUserId) {
        return null;
      }
      return GuideV3CardRefineRecord.fromJson(json['record']);
    } catch (_) {
      return null;
    }
  }
}

/// 測試與沒有 Hive 的地方用。
class InMemoryGuideV3CardRefineStore implements GuideV3CardRefinePort {
  InMemoryGuideV3CardRefineStore({DateTime Function()? now})
      : _now = now ?? DateTime.now;

  final DateTime Function() _now;
  final Map<String, GuideV3CardRefineRecord> records = {};

  @override
  Future<GuideV3CardRefineRecord?> load(GuideV3CardIdentity identity) async {
    final record = records[identity.key];
    if (record == null) return null;
    if (record.expiredAt(_now())) {
      records.remove(identity.key);
      return null;
    }
    return record;
  }

  Future<void> _update(
    GuideV3CardIdentity identity,
    GuideV3CardRefineRecord Function(GuideV3CardRefineRecord record) change,
  ) async {
    final current = await load(identity) ??
        GuideV3CardRefineRecord(createdAt: _now().toUtc());
    records[identity.key] = change(current);
  }

  @override
  Future<void> recordSuccess(
    GuideV3CardIdentity identity,
    String requestId, {
    GuideV3RefinePending? keepPending,
  }) =>
      _update(
        identity,
        (record) => record.withSuccess(requestId, keepPending: keepPending),
      );

  @override
  Future<void> setEffectiveTask(
    GuideV3CardIdentity identity,
    String effectiveTask,
  ) =>
      _update(identity, (record) => record.withEffectiveTask(effectiveTask));

  @override
  Future<void> savePending(
    GuideV3CardIdentity identity,
    GuideV3RefinePending pending,
  ) =>
      _update(identity, (record) => record.withPending(pending));

  @override
  Future<void> clearPending(
    GuideV3CardIdentity identity,
    String requestId,
  ) async {
    final current = await load(identity);
    if (current?.pending?.requestId != requestId) return;
    records[identity.key] = current!.withPending(null);
  }
}
