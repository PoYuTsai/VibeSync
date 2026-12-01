import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:hive_ce/hive_ce.dart';

/// 微調結果只是「還沒送出的草稿」，留一天就夠：使用者離開畫面再回來時還能接著
/// 用，但不會變成一份長期堆在裝置上的聊天內容備份。
const Duration kReplyRefineDraftTtl = Duration(hours: 24);

/// 一則回覆最後一個成功的微調版本。
///
/// 版本堆疊本身是面板的 UI state，不進 `AnalysisRecord`（片段快照依
/// `AnalysisFragmentPolicy` 不可變）；這裡只留最後一版，避免「調了三輪、關掉
/// 畫面全沒了」。
class ReplyRefineDraft {
  const ReplyRefineDraft({
    required this.ownerUserId,
    required this.originDigest,
    required this.refinedText,
    required this.savedAt,
    this.requestId,
    this.effectiveTask,
  });

  final String ownerUserId;
  final String originDigest;
  final String refinedText;
  final DateTime savedAt;
  final String? requestId;

  /// 任務卡：這一版的有效任務（#128 規格 3.8，只用來顯示那一版的快捷指令）；一般微調沒有。
  final String? effectiveTask;

  Map<String, dynamic> toJson() => {
        'ownerUserId': ownerUserId,
        'originDigest': originDigest,
        'refinedText': refinedText,
        'savedAt': savedAt.toUtc().toIso8601String(),
        if (requestId != null) 'requestId': requestId,
        if (effectiveTask != null) 'effectiveTask': effectiveTask,
      };

  static ReplyRefineDraft? fromJson(dynamic raw) {
    if (raw is! Map) return null;
    final json = Map<String, dynamic>.from(raw);
    final ownerUserId = json['ownerUserId'];
    final originDigest = json['originDigest'];
    final refinedText = json['refinedText'];
    final savedAt = DateTime.tryParse(json['savedAt']?.toString() ?? '');
    final requestId = json['requestId'];
    final effectiveTask = json['effectiveTask'];
    if (ownerUserId is! String ||
        ownerUserId.trim().isEmpty ||
        originDigest is! String ||
        originDigest.isEmpty ||
        refinedText is! String ||
        refinedText.trim().isEmpty ||
        savedAt == null) {
      return null;
    }
    return ReplyRefineDraft(
      ownerUserId: ownerUserId,
      originDigest: originDigest,
      refinedText: refinedText,
      savedAt: savedAt.toUtc(),
      requestId: requestId is String && requestId.isNotEmpty ? requestId : null,
      effectiveTask: effectiveTask is String && effectiveTask.isNotEmpty
          ? effectiveTask
          : null,
    );
  }
}

/// [scope]＝草稿的分區：一般微調是 null；v3 任務卡帶卡片規格（主審第 1 輪 P2-2）。
/// 同一句原句，一般微調調出來的稿（例如推進卡不能有的徵求同意問句）不能被任務卡
/// 預選採用——那會完全繞過伺服器的任務卡檢查。
abstract class ReplyRefineDraftStore {
  Future<ReplyRefineDraft?> loadFor({
    required String ownerUserId,
    required String originText,
    String? scope,
  });

  Future<void> save({
    required String ownerUserId,
    required String originText,
    required String refinedText,
    String? requestId,
    String? scope,
    String? effectiveTask,
  });
}

/// 一般微調的 digest 跟以前一樣（24 小時內存的舊稿照樣讀得回來）；有分區時把分區和
/// 原句一起 JSON 編碼再算，跟一般微調的鑰匙不可能撞在一起。
String replyRefineOriginDigest(String originText, {String? scope}) => sha256
    .convert(utf8.encode(
      scope == null
          ? originText.trim()
          : jsonEncode([scope, originText.trim()]),
    ))
    .toString();

class InMemoryReplyRefineDraftStore implements ReplyRefineDraftStore {
  InMemoryReplyRefineDraftStore({DateTime Function()? now})
      : _now = now ?? DateTime.now;

  final DateTime Function() _now;
  final Map<String, ReplyRefineDraft> _drafts = {};

  static String _key(String ownerUserId, String originDigest) =>
      '${ownerUserId.trim()}::$originDigest';

  @override
  Future<ReplyRefineDraft?> loadFor({
    required String ownerUserId,
    required String originText,
    String? scope,
  }) async {
    final draft = _drafts[
        _key(ownerUserId, replyRefineOriginDigest(originText, scope: scope))];
    if (draft == null) return null;
    if (_now().toUtc().difference(draft.savedAt) >= kReplyRefineDraftTtl) {
      return null;
    }
    return draft;
  }

  @override
  Future<void> save({
    required String ownerUserId,
    required String originText,
    required String refinedText,
    String? requestId,
    String? scope,
    String? effectiveTask,
  }) async {
    final originDigest = replyRefineOriginDigest(originText, scope: scope);
    _drafts[_key(ownerUserId, originDigest)] = ReplyRefineDraft(
      ownerUserId: ownerUserId.trim(),
      originDigest: originDigest,
      refinedText: refinedText,
      savedAt: _now().toUtc(),
      requestId: requestId,
      effectiveTask: effectiveTask,
    );
  }
}

/// 存在既有的 AES-256 加密 settings box；刪除帳號走 `StorageService.clearAll()` 時一併清掉。
/// 登出不清（照帳號分開，過期就不用）。
class HiveReplyRefineDraftStore implements ReplyRefineDraftStore {
  HiveReplyRefineDraftStore(this._openBox, {DateTime Function()? now})
      : _now = now ?? DateTime.now;

  final Box Function() _openBox;
  final DateTime Function() _now;

  static const storageKeyPrefix = 'reply_refine_draft:v1:';

  static String _storageKey(String ownerUserId, String originDigest) {
    final encodedOwner =
        base64Url.encode(utf8.encode(ownerUserId.trim())).replaceAll('=', '');
    return '$storageKeyPrefix$encodedOwner:$originDigest';
  }

  @override
  Future<ReplyRefineDraft?> loadFor({
    required String ownerUserId,
    required String originText,
    String? scope,
  }) async {
    final box = _openBox();
    final originDigest = replyRefineOriginDigest(originText, scope: scope);
    final key = _storageKey(ownerUserId, originDigest);
    final draft = _decode(box.get(key));
    // 這裡和 optimize pending identity 的處理刻意不同：那一份讀不出來會 throw，
    // 因為它代表可能已扣過費的身分，刪掉就可能重複扣。這裡只是方便用的草稿快取，
    // 讀不出來就當作沒有並清掉，不能為了它把畫面擋住。
    if (draft == null ||
        draft.ownerUserId != ownerUserId.trim() ||
        draft.originDigest != originDigest ||
        _now().toUtc().difference(draft.savedAt) >= kReplyRefineDraftTtl) {
      if (box.containsKey(key)) await box.delete(key);
      return null;
    }
    return draft;
  }

  @override
  Future<void> save({
    required String ownerUserId,
    required String originText,
    required String refinedText,
    String? requestId,
    String? scope,
    String? effectiveTask,
  }) async {
    final box = _openBox();
    final originDigest = replyRefineOriginDigest(originText, scope: scope);
    final draft = ReplyRefineDraft(
      ownerUserId: ownerUserId.trim(),
      originDigest: originDigest,
      refinedText: refinedText,
      savedAt: _now().toUtc(),
      requestId: requestId,
      effectiveTask: effectiveTask,
    );
    await box.put(
      _storageKey(draft.ownerUserId, originDigest),
      jsonEncode(draft.toJson()),
    );
    await _purgeExpired(box);
  }

  /// 每次存檔順手掃掉過期的舊草稿，免得每調一則新回覆就永久多一把鑰匙。
  Future<void> _purgeExpired(Box box) async {
    final now = _now().toUtc();
    final expiredKeys = <dynamic>[];
    for (final key in box.keys) {
      if (key is! String || !key.startsWith(storageKeyPrefix)) continue;
      final draft = _decode(box.get(key));
      if (draft == null ||
          now.difference(draft.savedAt) >= kReplyRefineDraftTtl) {
        expiredKeys.add(key);
      }
    }
    for (final key in expiredKeys) {
      await box.delete(key);
    }
  }

  static ReplyRefineDraft? _decode(dynamic raw) {
    if (raw is! String) return null;
    try {
      return ReplyRefineDraft.fromJson(jsonDecode(raw));
    } catch (_) {
      return null;
    }
  }
}
