// 生活圈的活動頁（規格 8.5 末的 PR-7e 定案，`mode: practice_circle_activity`；App 在 PR-8c）。
//
// 列的是 AI 回你、AI 按你讚，新的在前。誰看得到、未讀、已讀都由 server 決定，App 只呈現：
// - 壞掉的一筆只丟那一筆（同動態）；整頁的形狀不對（`items` 不是陣列、游標壞掉）才算讀取失敗。
// - `target`（AI 回應的你的那一則）讀不到時是 null：這一筆照樣列，只是不顯示你的那一則。
import 'practice_circle_feed.dart';

/// 這一筆是什麼：AI 回了你，或 AI 按了你的讚。
enum CircleActivityKind {
  reply('reply'),
  like('like');

  const CircleActivityKind(this.wireName);

  final String wireName;

  static CircleActivityKind? fromWire(Object? raw) {
    for (final kind in values) {
      if (kind.wireName == raw) return kind;
    }
    return null;
  }
}

/// AI 回應的是你的哪一則（你的回覆，`u:{uuid}`）。
class CircleActivityTarget {
  const CircleActivityTarget({required this.key, required this.body});

  final String key;
  final String body;

  static CircleActivityTarget? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final key = raw['key'];
    final body = raw['body'];
    if (key is! String || !isCircleNodeKey(key)) return null;
    if (body is! String || body.trim().isEmpty) return null;
    return CircleActivityTarget(key: key, body: body);
  }
}

/// 活動頁的一筆。
class CircleActivityItem {
  const CircleActivityItem({
    required this.key,
    required this.kind,
    required this.author,
    this.body,
    required this.postKey,
    this.postAuthor,
    this.target,
    required this.at,
    this.unread = false,
  });

  /// AI 的那一列（`u:{uuid}`）。回覆的話就是串詳情裡同一個節點的鍵。
  final String key;
  final CircleActivityKind kind;

  /// 回你或按你讚的 AI。
  final CircleAuthor author;

  /// AI 回你的話；按讚是 null。
  final String? body;

  /// 在哪一串（點進串詳情用）。
  final String postKey;

  /// 那一串的貼文作者；不在名冊了是 null。
  final CircleAuthor? postAuthor;

  /// AI 回應的你的那一則；讀不到時是 null（不顯示你的那一則）。
  final CircleActivityTarget? target;

  /// 出現的時刻（UTC）。
  final DateTime at;

  /// 比你上次打開活動頁時新（server 照標已讀之前的狀態算）。
  final bool unread;

  /// 點進串詳情時捲到哪一則：回覆是 AI 的那一則；按讚是被按讚的你的那一則（讀不到就不捲）。
  String? get focusKey => kind == CircleActivityKind.reply ? key : target?.key;

  /// 壞掉的一筆回 null（呼叫端只丟這一筆）：鍵、種類、作者、貼文鍵、時刻要對；回覆一定要有內文。
  static CircleActivityItem? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final key = raw['key'];
    final kind = CircleActivityKind.fromWire(raw['kind']);
    final author = CircleAuthor.fromJson(raw['author']);
    final postKey = raw['postKey'];
    final atRaw = raw['at'];
    final at = atRaw is String ? DateTime.tryParse(atRaw) : null;
    if (key is! String ||
        !isCircleNodeKey(key) ||
        kind == null ||
        author == null ||
        postKey is! String ||
        !isCirclePostKey(postKey) ||
        at == null) {
      return null;
    }
    String? body;
    if (kind == CircleActivityKind.reply) {
      final rawBody = raw['body'];
      if (rawBody is! String || rawBody.trim().isEmpty) return null;
      body = rawBody;
    }
    return CircleActivityItem(
      key: key,
      kind: kind,
      author: author,
      body: body,
      postKey: postKey,
      postAuthor: CircleAuthor.fromJson(raw['postAuthor']),
      target: CircleActivityTarget.fromJson(raw['target']),
      at: at.toUtc(),
      unread: raw['unread'] == true,
    );
  }
}

/// 活動頁的一頁。
class CircleActivityPage {
  const CircleActivityPage({
    required this.items,
    required this.nextCursor,
    required this.features,
    this.seen,
  });

  final List<CircleActivityItem> items;

  /// 下一頁的游標；null＝沒有更早的了。
  final String? nextCursor;
  final CircleFeatures features;

  /// 第一頁帶 `markSeen` 時：已讀記下來了是 true，沒記下來是 false（下次打開再標）；沒帶時
  /// server 不回，是 null。
  final bool? seen;

  /// server 回應（已確認是 200 的 Map）→ 一頁。`items` 不是陣列、游標不是 null 也不是非空字串：
  /// 整份壞掉，回 null（呼叫端當成讀取失敗，顯示重試）。單筆壞掉只丟那一筆，同一頁重複的鍵只留
  /// 第一筆。
  static CircleActivityPage? fromJson(Map<Object?, Object?> raw) {
    final itemsRaw = raw['items'];
    if (itemsRaw is! List) return null;
    final cursorRaw = raw['nextCursor'];
    if (cursorRaw != null &&
        (cursorRaw is! String || cursorRaw.trim().isEmpty)) {
      return null;
    }
    final seenKeys = <String>{};
    final items = <CircleActivityItem>[];
    for (final item in itemsRaw) {
      final parsed = CircleActivityItem.fromJson(item);
      if (parsed != null && seenKeys.add(parsed.key)) items.add(parsed);
    }
    final seen = raw['seen'];
    return CircleActivityPage(
      items: List.unmodifiable(items),
      nextCursor: cursorRaw as String?,
      features: CircleFeatures.fromJson(raw['features']),
      seen: seen is bool ? seen : null,
    );
  }
}
