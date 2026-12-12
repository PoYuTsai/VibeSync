import 'dart:convert';

import 'package:hive_ce/hive_ce.dart';

/// 在途 hint 扣費 requestId 的持久化快照。
///
/// controller 是 autoDispose：離開練習室／app 回收後記憶體的
/// `_pendingHintRequestId` 就消失。若 server 已入帳但 client 沒收到回應，
/// 重建後再按 hint 必須沿用同一個 requestId，server 才能 replay 上次結果
/// 而不是重新生成再扣一次。指紋＝sessionId＋aiCount（當下 AI 回覆數）：
/// 任一不吻合＝針對別的 turn，一律作廢鑄新 id。
class PracticePendingHint {
  const PracticePendingHint({
    required this.sessionId,
    required this.aiCount,
    required this.requestId,
    this.prefetchOnly = false,
    this.quoteIdentity,
    this.ownerRecorded = false,
    this.ownerId,
    this.writeToken,
  });

  final String sessionId;
  final int aiCount;
  final String requestId;

  /// 這筆有沒有記下登入者（#173 主審第 1 輪 P1）。9c 之前的版本寫的沒有，讀成 false。
  final bool ownerRecorded;

  /// 寫下這筆時登入的是誰（[ownerRecorded] 時才有意義；未登入是 null）。
  final String? ownerId;

  /// 這一次寫入的憑證（#173 主審第 2 輪根因二）：每寫一次就換一個新的。清除時拿它比對，只清得到
  /// 自己寫的那一筆：同一個 id 之後被別的控制器（或自己下一次按提示）又寫了一次，憑證就不一樣，
  /// 舊的那一邊清不到。舊版寫的沒有，讀成 null。
  final String? writeToken;

  /// 這筆是不是 [owner] 這個帳號的，能不能拿來沿用。
  ///
  /// 記了登入者的只給同一個登入者：換了帳號，連同裡面的引用狀態都當作沒有（同一台手機換人
  /// 登入，接回的可能是上一個帳號的場次）。9c 之前的版本寫的沒有登入者、也沒有引用欄位，照舊
  /// 只看場次與回合：裡面沒有引用資料；伺服器的提示紀錄按帳號分開，別的帳號拿這個 id 也重播
  /// 不到原帳號的提示；保留下來，更新 App 之前已經扣了的那一發才重播得到。沒有登入者卻有
  /// 引用欄位的（不會有正式版寫過）不給任何人用。
  bool belongsTo(String? owner) {
    if (ownerRecorded) return ownerId == owner;
    return !prefetchOnly && quoteIdentity == null;
  }

  /// 這個 id 只用在預先產生，還沒有正式按提示送出過（生活圈私訊引用，PR-9c）。
  ///
  /// server 對同一個 requestId 一律重播存好的結果，不比對引用（9b 留給 9c 的縫），所以
  /// 引用列出現、換一則、送出或取消之後，預先產生的那一發就對不上了，要換新的 id。
  /// 只有這種 id 可以換：預先產生的那一發沒被用就不扣額度。正式送出過的 id 可能已經
  /// 扣了，換掉會多扣一次，所以一律沿用。舊版存的紀錄沒有這個欄位，讀成 false（不換）。
  final bool prefetchOnly;

  /// 產生這個 id 時的引用狀態：`ref`（稍早回過那則貼文）或 `ref|fresh`（引用列還掛著），
  /// 沒有引用是 null。跟現在的引用狀態不一樣、而且 [prefetchOnly] 時，換新的 id。
  final String? quoteIdentity;

  Map<String, dynamic> toJson() => {
        'sessionId': sessionId,
        'aiCount': aiCount,
        'requestId': requestId,
        if (prefetchOnly) 'prefetchOnly': true,
        if (quoteIdentity != null) 'quote': quoteIdentity,
        // 未登入也寫（null）：有這個鍵就是記了登入者的版本。
        if (ownerRecorded) 'owner': ownerId,
        if (writeToken != null) 'writeToken': writeToken,
      };

  /// 欄位缺漏／型別不對回 null（當不存在），絕不丟例外。
  static PracticePendingHint? fromJson(Map<String, dynamic> json) {
    final sessionId = json['sessionId'];
    final aiCount = json['aiCount'];
    final requestId = json['requestId'];
    if (sessionId is! String || sessionId.isEmpty) return null;
    if (aiCount is! int) return null;
    if (requestId is! String || requestId.isEmpty) return null;
    final quote = json['quote'];
    final owner = json['owner'];
    final token = json['writeToken'];
    return PracticePendingHint(
      sessionId: sessionId,
      aiCount: aiCount,
      requestId: requestId,
      prefetchOnly: json['prefetchOnly'] == true,
      quoteIdentity: quote is String && quote.isNotEmpty ? quote : null,
      ownerRecorded: json.containsKey('owner'),
      // 型別不對當成未登入：只給同樣未登入的時候用，不會變成別人的。
      ownerId: owner is String && owner.trim().isNotEmpty ? owner : null,
      writeToken: token is String && token.isNotEmpty ? token : null,
    );
  }
}

/// 在途 hint requestId 的本地存取。損毀資料讀取時當不存在；正式送出
/// billable Hint 前，寫入失敗必須可被 controller 觀察並中止 dispatch，
/// 否則 process kill 後無法用同一 id replay，可能重複扣費。
///
/// 一個帳號、一場、一個回合只有一格，也只有 [save] 會把 id 寫進去（#173 主審第 2 輪根因二與新增 P1）：
/// - 帳號是格子的一部分：換人登入寫不到、也清不到上一個帳號的那一格。
/// - 每次寫入都帶新的 [PracticePendingHint.writeToken]；[clearFor] 帶著憑證時只清得到自己寫的那一筆。
/// - 舊版不分帳號的紀錄只讀不寫、也不清（還不知道是誰的，原件留著），只有全域 [clear] 會清。這一格
///   清掉時舊版還留著同一場同一回合的紀錄，就改記「舊版處理過了」，之後不再退回舊版（#173 主審第 3 輪
///   P2）。
abstract class PracticePendingHintStore {
  /// 最近一次 [save] 的那筆（記憶體版本記得；正式版本只回舊版「最近一筆」的原件）。只給測試與
  /// 診斷用，正式讀取一律用 [loadFor]。
  PracticePendingHint? load();

  /// [ownerId] 這個帳號在這一場這一回合的在途快照。這一格沒有時退回舊版不分帳號的紀錄（只讀；
  /// 能不能給這個帳號用，由呼叫端看 [PracticePendingHint.belongsTo]）；這一格記著舊版處理過了就不退回。
  /// 無資料或損毀回 null。
  PracticePendingHint? loadFor({
    required String sessionId,
    required int aiCount,
    required String? ownerId,
  });

  /// 寫進 [pending] 記下的帳號（[PracticePendingHint.ownerId]）、場次與回合的那一格，一次寫完。
  Future<void> save(PracticePendingHint pending);

  /// 清除所有 pending（含舊版的紀錄）。只供明確全域 reset／測試使用。
  Future<void> clear();

  /// 只清 [ownerId] 這個帳號這一場這一回合的那一格，而且裡面要還是 [requestId]：
  /// - [writeToken] 不是 null：還要是這個憑證寫的（自己那一次寫入）；之後別人重寫的不動。
  /// - [writeToken] 是 null：只給「這個 id 的結果已經存好」的情形用（例如接回時看到存好的提示），
  ///   同一個 id 不管誰寫的都可以清。
  ///
  /// 舊版不分帳號的紀錄一律不動；舊版還留著同一場同一回合的紀錄時，這一格改記「舊版處理過了」，不刪。
  Future<void> clearFor({
    required String sessionId,
    required int aiCount,
    required String? ownerId,
    required String requestId,
    required String? writeToken,
  });
}

/// 測試／無持久化情境用的記憶體版本（沒有舊版紀錄）。
class InMemoryPracticePendingHintStore implements PracticePendingHintStore {
  final Map<String, PracticePendingHint> _pendingBySlot = {};
  String? _latestSlot;

  static String _slot({
    required String? ownerId,
    required String sessionId,
    required int aiCount,
  }) =>
      jsonEncode([ownerId, sessionId.trim(), aiCount]);

  @override
  PracticePendingHint? load() =>
      _latestSlot == null ? null : _pendingBySlot[_latestSlot];

  @override
  PracticePendingHint? loadFor({
    required String sessionId,
    required int aiCount,
    required String? ownerId,
  }) =>
      _pendingBySlot[_slot(
        ownerId: ownerId,
        sessionId: sessionId,
        aiCount: aiCount,
      )];

  @override
  Future<void> save(PracticePendingHint pending) async {
    final slot = _slot(
      ownerId: pending.ownerId,
      sessionId: pending.sessionId,
      aiCount: pending.aiCount,
    );
    _pendingBySlot[slot] = pending;
    _latestSlot = slot;
  }

  @override
  Future<void> clear() async {
    _pendingBySlot.clear();
    _latestSlot = null;
  }

  @override
  Future<void> clearFor({
    required String sessionId,
    required int aiCount,
    required String? ownerId,
    required String requestId,
    required String? writeToken,
  }) async {
    final slot =
        _slot(ownerId: ownerId, sessionId: sessionId, aiCount: aiCount);
    final current = _pendingBySlot[slot];
    if (current == null || current.requestId != requestId) return;
    if (writeToken != null && current.writeToken != writeToken) return;
    _pendingBySlot.remove(slot);
    if (_latestSlot == slot) {
      _latestSlot = _pendingBySlot.isEmpty ? null : _pendingBySlot.keys.last;
    }
  }
}

/// 正式版本：JSON 存進既有的加密 settings box。比照
/// HivePracticeDrawDraftStore 刻意不新增 Hive typeId／adapter／migration——
/// 這是少量、短命的 per-session 狀態，JSON 足矣。
///
/// 收 box **getter** 而非 box 本身：延遲到每次讀寫才取 box，且全程包在
/// try-catch 裡——box 沒開（headless／widget 測試環境）只是退化成
/// 「不持久化」，絕不在 provider 建構期丟例外。
///
/// Hive 的 put／delete 在呼叫當下（第一個 await 之前）就改好記憶體裡的值，所以 [clearFor] 的
/// 「讀、比對、刪」中間插不進別人的寫入。
class HivePracticePendingHintStore implements PracticePendingHintStore {
  HivePracticePendingHintStore(this._openBox);

  final Box Function() _openBox;

  /// 舊版「最近一筆」的鍵，也是所有提示 pending 鍵的開頭（登出清理靠這個開頭找）。
  static const String storageKey = 'practice_pending_hint';

  /// 這一版的格子：帳號＋場次＋回合（#173 主審第 2 輪新增 P1）。未登入用 `-`（不會跟任何帳號的
  /// 編碼撞在一起）。
  static String storageKeyFor({
    required String? ownerId,
    required String sessionId,
    required int aiCount,
  }) {
    final owner = ownerId == null ? '-' : _encode(ownerId);
    return '$storageKey:v3:$owner:${_encode(sessionId.trim())}:$aiCount';
  }

  /// 舊版不分帳號的分場鍵（#173 第 3 輪之前寫的）：只讀。
  static String legacyStorageKeyFor({
    required String sessionId,
    required int aiCount,
  }) =>
      '$storageKey:v2:${_encode(sessionId.trim())}:$aiCount';

  static String _encode(String value) =>
      base64Url.encode(utf8.encode(value)).replaceAll('=', '');

  @override
  PracticePendingHint? load() {
    try {
      return _decode(_openBox().get(storageKey));
    } catch (_) {
      // 損毀／舊格式：當作沒有在途 hint，退回鑄新 id。
      return null;
    }
  }

  @override
  PracticePendingHint? loadFor({
    required String sessionId,
    required int aiCount,
    required String? ownerId,
  }) {
    try {
      final box = _openBox();
      final raw = box.get(storageKeyFor(
        ownerId: ownerId,
        sessionId: sessionId,
        aiCount: aiCount,
      ));
      final current = _decode(raw);
      if (_matches(current, sessionId: sessionId, aiCount: aiCount) &&
          current!.ownerId == ownerId) {
        return current;
      }
      // 這個帳號在這一場這一回合已經處理過舊版的紀錄：不再退回舊版（#173 主審第 3 輪 P2）。
      if (_isLegacyHandled(
        raw,
        sessionId: sessionId,
        aiCount: aiCount,
        ownerId: ownerId,
      )) {
        return null;
      }

      // 這一格沒有：舊版的分場鍵、再來是「最近一筆」，指紋吻合就給呼叫端判斷能不能用。只讀，原件
      // 不動；這個帳號沿用的話，寫的是自己的那一格。
      return _legacyFor(box, sessionId: sessionId, aiCount: aiCount);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> save(PracticePendingHint pending) async {
    final box = _openBox();
    // 唯一的寫入點：這個帳號的那一格，一次 put（#173 主審第 2 輪根因二）。
    await box.put(
      storageKeyFor(
        ownerId: pending.ownerId,
        sessionId: pending.sessionId,
        aiCount: pending.aiCount,
      ),
      jsonEncode(pending.toJson()),
    );
  }

  @override
  Future<void> clear() async {
    try {
      final box = _openBox();
      final keys = box.keys
          .where((key) =>
              key is String &&
              (key == storageKey || key.startsWith('$storageKey:')))
          .toList(growable: false);
      for (final key in keys) {
        await box.delete(key);
      }
    } catch (_) {
      // 清失敗留下的殘骸靠指紋不吻合自然作廢。
    }
  }

  @override
  Future<void> clearFor({
    required String sessionId,
    required int aiCount,
    required String? ownerId,
    required String requestId,
    required String? writeToken,
  }) async {
    try {
      final box = _openBox();
      final key = storageKeyFor(
        ownerId: ownerId,
        sessionId: sessionId,
        aiCount: aiCount,
      );
      final current = _decode(box.get(key));
      // 只清 [loadFor] 會交給這個帳號的那一筆（格子裡寫的帳號也要對）。
      if (!_matches(current, sessionId: sessionId, aiCount: aiCount) ||
          current!.ownerId != ownerId ||
          current.requestId != requestId) {
        return;
      }
      if (writeToken != null && current.writeToken != writeToken) return;
      // 舊版的原件留著（還不知道是誰的）。這一格一刪，下一次讀就退回舊版，又拿到這個帳號用過的舊 id，
      // 伺服器重播第一份（#173 主審第 3 輪 P2）。舊版還留著這一場這一回合的紀錄，就把這一格改記成
      // 「舊版處理過了」（一次 put），不刪。
      if (_legacyFor(box, sessionId: sessionId, aiCount: aiCount) != null) {
        await box.put(
          key,
          jsonEncode(_legacyHandledMarker(
            sessionId: sessionId,
            aiCount: aiCount,
            ownerId: ownerId,
          )),
        );
      } else {
        await box.delete(key);
      }
    } catch (_) {
      // 清不掉留下的是可以重播的紀錄：之後沿用同一個 id，伺服器重播，不會多扣。
    }
  }

  /// 舊版不分帳號的紀錄：分場鍵、再來是「最近一筆」，場次與回合要對得上。
  static PracticePendingHint? _legacyFor(
    Box box, {
    required String sessionId,
    required int aiCount,
  }) {
    for (final key in [
      legacyStorageKeyFor(sessionId: sessionId, aiCount: aiCount),
      storageKey,
    ]) {
      final legacy = _decode(box.get(key));
      if (_matches(legacy, sessionId: sessionId, aiCount: aiCount)) {
        return legacy;
      }
    }
    return null;
  }

  /// 「舊版處理過了」的記號（#173 主審第 3 輪 P2）：這個帳號在這一場這一回合用過（或拿到結果）之後，
  /// 不再退回舊版的紀錄。沒有 requestId，任何讀法都不會把它當成可以沿用的 id。
  static const String _legacyHandledField = 'legacyHandled';

  static Map<String, dynamic> _legacyHandledMarker({
    required String sessionId,
    required int aiCount,
    required String? ownerId,
  }) =>
      {
        'sessionId': sessionId.trim(),
        'aiCount': aiCount,
        'owner': ownerId,
        _legacyHandledField: true,
      };

  static bool _isLegacyHandled(
    dynamic raw, {
    required String sessionId,
    required int aiCount,
    required String? ownerId,
  }) {
    if (raw is! String) return false;
    try {
      final decoded = jsonDecode(raw);
      return decoded is Map &&
          decoded[_legacyHandledField] == true &&
          decoded['sessionId'] == sessionId.trim() &&
          decoded['aiCount'] == aiCount &&
          decoded['owner'] == ownerId;
    } catch (_) {
      return false;
    }
  }

  static PracticePendingHint? _decode(dynamic raw) {
    if (raw is! String) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      return PracticePendingHint.fromJson(Map<String, dynamic>.from(decoded));
    } catch (_) {
      return null;
    }
  }

  static bool _matches(
    PracticePendingHint? pending, {
    required String sessionId,
    required int aiCount,
  }) =>
      pending?.sessionId == sessionId.trim() && pending?.aiCount == aiCount;
}
