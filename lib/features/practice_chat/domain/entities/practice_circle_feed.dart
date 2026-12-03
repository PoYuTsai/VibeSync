// 「她們的動態」生活圈 feed 的資料（display-only，唯讀）。
//
// 唯一真相源是 Edge `practice-chat` 的 `mode: practice_circle_feed`（規格 8.4）。
// 跟 [PracticeMomentPost] 同一套原則：
// - 壞掉的一則只丟那一則，不讓整頁消失。
// - 認不得的值一律降級：頭像退回字加漸層、圖退回純文字、不認得的 kind 整則略過。
// - client 不自己判斷誰看得到：只顯示抽到的她、7 天範圍、過濾都由 server 裁決。
//
// 寫入只有按讚（PR-8a，`mode: practice_circle_like`，規格 7.1）；留言在之後的 PR。

/// feed 的分頁（規格 8.1）：追蹤中＝抽到的她；為你推薦＝她＋路人＋城市帳號。
enum CircleFeedTab {
  following('following'),
  forYou('for_you');

  const CircleFeedTab(this.wireName);

  /// 送給 server 的值。
  final String wireName;
}

/// 發文者的種類（規格 3.1）：她（已抽到的練習對象）、路人、城市帳號。
enum CircleAuthorKind { her, passerby, city }

CircleAuthorKind? _authorKindOf(Object? raw) {
  switch (raw) {
    case 'her':
      return CircleAuthorKind.her;
    case 'passerby':
      return CircleAuthorKind.passerby;
    case 'city':
      return CircleAuthorKind.city;
  }
  return null;
}

/// 路人頭像檔名就是名冊的 `assetId`（`pb_001`…`pb_100`，規格 4.6）。只認這個形狀：
/// server 給的值本就該合法，擋的是回應被污染時拿去組任意資產路徑。
final RegExp _passerbyAssetIdPattern = RegExp(r'^pb_\d{3}$');

/// 路人頭像的打包路徑；不合法的 id 回 null（畫面退回字加漸層）。
String? circlePasserbyAvatarAsset(String? assetId) {
  if (assetId == null || !_passerbyAssetIdPattern.hasMatch(assetId)) {
    return null;
  }
  return 'assets/images/practice_passersby/$assetId.jpg';
}

final RegExp _hexColorPattern = RegExp(r'^#([0-9A-Fa-f]{6})$');

/// `#RRGGBB` → 不透明的 ARGB 整數；格式不對回 null。
int? _argbOf(Object? raw) {
  if (raw is! String) return null;
  final match = _hexColorPattern.firstMatch(raw);
  if (match == null) return null;
  return 0xFF000000 | int.parse(match.group(1)!, radix: 16);
}

String? _nonEmptyString(Object? raw) {
  if (raw is! String) return null;
  return raw.trim().isEmpty ? null : raw;
}

int _nonNegativeInt(Object? raw) {
  if (raw is num && raw.isFinite && raw >= 0) return raw.toInt();
  return 0;
}

/// 路人與城市帳號的頭像規格：有圖讀圖，讀不到用一個字加漸層。
class CircleAvatarSpec {
  const CircleAvatarSpec({
    required this.assetId,
    required this.glyph,
    required this.colorA,
    required this.colorB,
  });

  /// 只在形狀合法時保留（見 [circlePasserbyAvatarAsset]）；城市帳號一律 null。
  final String? assetId;

  /// 退路用的一個字。
  final String glyph;

  /// 退路漸層的兩個顏色（ARGB）。
  final int colorA;
  final int colorB;

  static CircleAvatarSpec? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final glyph = _nonEmptyString(raw['glyph']);
    final colorA = _argbOf(raw['a']);
    final colorB = _argbOf(raw['b']);
    if (glyph == null || colorA == null || colorB == null) return null;
    final assetId = raw['assetId'];
    return CircleAvatarSpec(
      assetId: assetId is String && _passerbyAssetIdPattern.hasMatch(assetId)
          ? assetId
          : null,
      glyph: glyph,
      colorA: colorA,
      colorB: colorB,
    );
  }
}

/// 作者卡（規格 8.4 的 `author`）。
class CircleAuthor {
  const CircleAuthor({
    required this.kind,
    required this.id,
    required this.displayName,
    this.handle,
    this.avatar,
    this.canDm = false,
  });

  final CircleAuthorKind kind;

  /// 她是 `practice_girl_NNN`，路人是 `pb_NNN`，城市帳號是 `city_…`。
  final String id;
  final String displayName;

  /// 路人與城市帳號的帳號名（不含 @）；她沒有。
  final String? handle;

  /// 路人與城市帳號的頭像；她的頭像由 App 依 [id] 讀既有素材，這裡是 null。
  final CircleAvatarSpec? avatar;

  /// server 說可以私訊（只有已抽到的她，D1）。畫面另外再對一次圖鑑（14.4 雙重保險）。
  final bool canDm;

  bool get isHer => kind == CircleAuthorKind.her;

  static CircleAuthor? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final kind = _authorKindOf(raw['kind']);
    final id = _nonEmptyString(raw['id']);
    final displayName = _nonEmptyString(raw['displayName']);
    if (kind == null || id == null || displayName == null) return null;
    return CircleAuthor(
      kind: kind,
      id: id,
      displayName: displayName,
      handle: kind == CircleAuthorKind.her ? null : _nonEmptyString(raw['handle']),
      avatar: kind == CircleAuthorKind.her
          ? null
          : CircleAvatarSpec.fromJson(raw['avatar']),
      // 只有她能私訊：就算 server 對路人帶了 true 也不認（9.1）。
      canDm: kind == CircleAuthorKind.her && raw['canDm'] == true,
    );
  }
}

/// 一則留言（規格 8.4 的 `thread.preview[]`、8.5 串詳情的 `comments[]`）。
/// [n] 是這串裡的編號，[parentN] 是回覆對象的編號（null＝直接留在貼文底下），串詳情靠
/// 這兩個欄位組成留言樹。
class CircleComment {
  const CircleComment({
    required this.key,
    required this.n,
    this.parentN,
    required this.author,
    required this.body,
    required this.postedAt,
    this.likes = 0,
    this.likedByMe = false,
    this.likesReadAt = 0,
  });

  final String key;
  final int n;
  final int? parentN;
  final CircleAuthor author;
  final String body;
  final DateTime postedAt;

  /// 讚數；他按過讚時已經含他自己那一個（server 加的，規格 7.1）。
  final int likes;

  /// 這位使用者按過讚沒有；server 的按讚旗標關著時一律 false。
  final bool likedByMe;

  /// 這份資料是在 [CircleLikesClock] 走到多少時送出讀取的（0＝不知道，當成很舊）。
  final int likesReadAt;

  static CircleComment? fromJson(Object? raw, {int likesReadAt = 0}) {
    if (raw is! Map) return null;
    final key = _nonEmptyString(raw['key']);
    final n = raw['n'];
    final parentN = raw['parentN'];
    final author = CircleAuthor.fromJson(raw['author']);
    final body = _nonEmptyString(raw['body']);
    final postedAtRaw = raw['postedAt'];
    final postedAt =
        postedAtRaw is String ? DateTime.tryParse(postedAtRaw) : null;
    if (key == null ||
        n is! int ||
        n < 1 ||
        (parentN != null && (parentN is! int || parentN < 1)) ||
        author == null ||
        body == null ||
        postedAt == null) {
      return null;
    }
    return CircleComment(
      key: key,
      n: n,
      parentN: parentN as int?,
      author: author,
      body: body,
      postedAt: postedAt.toUtc(),
      likes: _nonNegativeInt(raw['likes']),
      likedByMe: raw['likedByMe'] == true,
      likesReadAt: likesReadAt,
    );
  }
}

/// 一串留言：壞掉的那一則連同它底下的回覆一起略過（回覆對象不在，就接不上），編號
/// 重複的只留第一則。順序照 server（依編號）。
List<CircleComment> parseCircleComments(
  List<Object?> raw, {
  int likesReadAt = 0,
}) {
  final kept = <int>{};
  final comments = <CircleComment>[];
  for (final item in raw) {
    final comment = CircleComment.fromJson(item, likesReadAt: likesReadAt);
    if (comment == null) continue;
    final parent = comment.parentN;
    if (parent != null && !kept.contains(parent)) continue;
    if (!kept.add(comment.n)) continue;
    comments.add(comment);
  }
  return List.unmodifiable(comments);
}

/// 串的狀態：ready＝留言都到了（或這串本來就沒有留言）；pending＝還在等生成。
enum CircleThreadStatus { ready, pending }

/// feed 裡一則貼文（規格 8.4 的 `items[]`，`kind: "post"`）。
class CirclePost {
  const CirclePost({
    required this.key,
    required this.author,
    required this.postedAt,
    required this.body,
    this.imageUrl,
    this.imageId,
    this.topicCode,
    this.topicTag,
    this.likes = 0,
    this.replies = 0,
    this.likedByMe = false,
    this.canLike = false,
    this.likesReadAt = 0,
    this.threadStatus = CircleThreadStatus.ready,
    this.preview = const <CircleComment>[],
  });

  /// 預覽最多幾則（規格 14.2：串預覽最多 2 則）。
  static const int maxPreview = 2;

  /// `c:{authorId}:{date}:{slot}` 或 `g:{profileId}:{date}:{slot}`（5.1）。
  final String key;
  final CircleAuthor author;
  final DateTime postedAt;
  final String body;

  /// 圖片 URL：她的生成配圖，或爆文的梗圖。畫面只信任本 app 的 Supabase host。
  final String? imageUrl;

  /// 她的配圖 id（圖鑑照片或情境圖），或爆文的 `viral_NN`。
  final String? imageId;

  /// 領域代碼（`D01`…）與顯示名；她的貼文沒有。
  final String? topicCode;
  final String? topicTag;

  /// 讚數；他按過讚時已經含他自己那一個（server 加的，規格 7.1）。
  final int likes;
  final int replies;

  /// 這位使用者按過讚沒有；server 的按讚旗標關著時一律 false。
  final bool likedByMe;

  /// 這則現在收不收按讚（feed 的 7 天內）。server 的按讚旗標開著才帶這個鍵，關著時沒有
  /// ＝false，所以它是 true 也代表 server 有開按讚。
  final bool canLike;

  /// 這份資料是在 [CircleLikesClock] 走到多少時送出讀取的（0＝不知道，當成很舊）。
  final int likesReadAt;
  final CircleThreadStatus threadStatus;
  final List<CircleComment> preview;

  /// 爆文的梗圖（`viral_01`…）：3:2、圖上有對白，要整張顯示不裁切（4A.9）。
  bool get hasViralImage =>
      imageId != null && RegExp(r'^viral_\d{2}$').hasMatch(imageId!);

  static CirclePost? fromJson(Object? raw, {int likesReadAt = 0}) {
    if (raw is! Map) return null;
    // 之後可能有別種 item（例如提示卡）：舊版 App 不認得就略過，不讓整頁消失。
    if (raw['kind'] != 'post') return null;
    final key = _nonEmptyString(raw['key']);
    final author = CircleAuthor.fromJson(raw['author']);
    final body = _nonEmptyString(raw['body']);
    final postedAtRaw = raw['postedAt'];
    final postedAt =
        postedAtRaw is String ? DateTime.tryParse(postedAtRaw) : null;
    if (key == null || author == null || body == null || postedAt == null) {
      return null;
    }
    final counts = raw['counts'];
    final thread = raw['thread'];
    final previewRaw = thread is Map ? thread['preview'] : null;
    final preview = <CircleComment>[];
    if (previewRaw is List) {
      for (final item in previewRaw) {
        final comment = CircleComment.fromJson(item, likesReadAt: likesReadAt);
        if (comment != null) preview.add(comment);
        if (preview.length >= maxPreview) break;
      }
    }
    return CirclePost(
      key: key,
      author: author,
      postedAt: postedAt.toUtc(),
      body: body,
      imageUrl: _nonEmptyString(raw['imageUrl']),
      imageId: _nonEmptyString(raw['imageId']),
      topicCode: _nonEmptyString(raw['topicCode']),
      topicTag: _nonEmptyString(raw['topicTag']),
      likes: counts is Map ? _nonNegativeInt(counts['likes']) : 0,
      replies: counts is Map ? _nonNegativeInt(counts['replies']) : 0,
      likedByMe: raw['likedByMe'] == true,
      canLike: raw['canLike'] == true,
      likesReadAt: likesReadAt,
      threadStatus: thread is Map && thread['status'] == 'pending'
          ? CircleThreadStatus.pending
          : CircleThreadStatus.ready,
      preview: List.unmodifiable(preview),
    );
  }
}

/// 熱門話題（為你推薦的話題列）。[topic] 是送回 server 篩選用的領域代碼。
class CircleTrendingTopic {
  const CircleTrendingTopic({required this.topic, required this.label});

  final String topic;
  final String label;

  static CircleTrendingTopic? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final topic = _nonEmptyString(raw['topic']);
    final label = _nonEmptyString(raw['label']);
    if (topic == null || label == null) return null;
    return CircleTrendingTopic(topic: topic, label: label);
  }
}

/// server 開了哪些功能（8.4：App 只顯示 server 說有的功能）。
class CircleFeatures {
  const CircleFeatures({
    this.circle = false,
    this.likes = false,
    this.replies = false,
    this.dmQuote = false,
  });

  /// 生活圈本身；不是 true 時 App 退回舊的動態畫面（14.5）。
  final bool circle;

  /// 按讚（`MOMENT_CIRCLE_LIKES_ENABLED`，規格 7.1）：不是 true 時不顯示按讚按鈕，讚數照舊
  /// 只顯示。
  final bool likes;

  /// 留言（之後的 PR）。
  final bool replies;

  /// 私訊時帶上貼文引用（之後的 PR）。
  final bool dmQuote;

  static CircleFeatures fromJson(Object? raw) {
    if (raw is! Map) return const CircleFeatures();
    return CircleFeatures(
      circle: raw['circle'] == true,
      likes: raw['likes'] == true,
      replies: raw['replies'] == true,
      dmQuote: raw['dmQuote'] == true,
    );
  }
}

/// 一頁 feed。
class CircleFeedPage {
  const CircleFeedPage({
    required this.items,
    required this.nextCursor,
    required this.trending,
    required this.features,
  });

  final List<CirclePost> items;

  /// 下一頁的游標；null＝最近 7 天看完了（或這一頁有一邊讀不到，重新整理再試）。
  final String? nextCursor;
  final List<CircleTrendingTopic> trending;
  final CircleFeatures features;

  /// server 回應（已確認是 200 的 Map）→ 一頁。分頁欄位跟單則貼文的容錯分開：
  /// - `items` 不是陣列、`nextCursor` 不是 null 也不是非空字串：整份壞掉，回 null，由
  ///   呼叫端當成讀取失敗（顯示重試）。游標壞掉不能當成「看完了」（#138 主審第 1 輪 P2）。
  /// - 單則壞掉只丟那一則，同一頁重複的鍵只留第一則。
  static CircleFeedPage? fromJson(
    Map<Object?, Object?> raw, {
    int likesReadAt = 0,
  }) {
    final itemsRaw = raw['items'];
    if (itemsRaw is! List) return null;
    final cursorRaw = raw['nextCursor'];
    if (!_isValidCursor(cursorRaw)) return null;
    final seen = <String>{};
    final items = <CirclePost>[];
    for (final item in itemsRaw) {
      final post = CirclePost.fromJson(item, likesReadAt: likesReadAt);
      if (post != null && seen.add(post.key)) items.add(post);
    }
    final trendingRaw = raw['trending'];
    final trending = <CircleTrendingTopic>[];
    if (trendingRaw is List) {
      for (final item in trendingRaw) {
        final topic = CircleTrendingTopic.fromJson(item);
        if (topic != null) trending.add(topic);
      }
    }
    return CircleFeedPage(
      items: List.unmodifiable(items),
      nextCursor: cursorRaw as String?,
      trending: List.unmodifiable(trending),
      features: CircleFeatures.fromJson(raw['features']),
    );
  }
}

final RegExp _circlePostKeyPattern =
    RegExp(r'^[cg]:[a-z0-9_]+:(\d{4})-(\d{2})-(\d{2}):[01]$');

/// 貼文鍵的格式（同 server 的 `circleAuthorOfKey`）：`c:{作者}:{YYYY-MM-DD}:{0|1}`（路人、
/// 城市帳號）或 `g:{她}:{…}`，日期要是真的日期。串詳情拿到格式不對的鍵就直接說看不到、
/// 不打 API（#141 主審 P3）；看不看得到還是 server 決定。
bool isCirclePostKey(String key) {
  final match = _circlePostKeyPattern.firstMatch(key);
  if (match == null) return false;
  final year = int.parse(match[1]!);
  final month = int.parse(match[2]!);
  final day = int.parse(match[3]!);
  final date = DateTime.utc(year, month, day);
  // DateTime 會把 2 月 30 日進位成 3 月 2 日：對不回去就不是真的日期。
  return date.year == year && date.month == month && date.day == day;
}

final RegExp _circleAuthorIdPattern =
    RegExp(r'^(?:pb_\d+|city_[a-z0-9_]+|practice_girl_\d+)$');

/// 個人頁的帳號 id：路人 `pb_…`、城市帳號 `city_…`、她 `practice_girl_…`。格式不對就直接說
/// 看不到、不打 API（#141 主審 P3）。只看前綴與字元，不限位數：名冊以後多到四位數也照樣
/// 打得開（預審 P3）；新的帳號種類 App 本來就畫不出來（`CircleAuthor.fromJson` 不認），
/// 到時候兩邊一起改。
bool isCircleAuthorId(String id) => _circleAuthorIdPattern.hasMatch(id);

/// 分頁游標只收 null 或非空字串；其他型別代表回應壞掉（#138 主審第 1 輪 P2）。
bool _isValidCursor(Object? raw) =>
    raw == null || (raw is String && raw.trim().isNotEmpty);

/// 串詳情（規格 8.5 的 `practice_circle_thread`）：貼文本身、整串已經到時間的留言。
class CircleThreadDetail {
  const CircleThreadDetail({
    required this.post,
    required this.comments,
    required this.features,
  });

  final CirclePost post;
  final List<CircleComment> comments;
  final CircleFeatures features;

  /// 貼文壞掉、或 `comments` 不是陣列：整份壞掉，回 null（由呼叫端當成讀取失敗）。
  static CircleThreadDetail? fromJson(
    Map<Object?, Object?> raw, {
    int likesReadAt = 0,
  }) {
    final post = CirclePost.fromJson(raw['post'], likesReadAt: likesReadAt);
    final commentsRaw = raw['comments'];
    if (post == null || commentsRaw is! List) return null;
    return CircleThreadDetail(
      post: post,
      comments: parseCircleComments(commentsRaw, likesReadAt: likesReadAt),
      features: CircleFeatures.fromJson(raw['features']),
    );
  }
}

/// 個人頁的分頁（規格 14.1）：貼文、回覆。
enum CircleProfileTab {
  posts('posts'),
  replies('replies');

  const CircleProfileTab(this.wireName);

  final String wireName;
}

/// 個人頁的卡片：作者、自介、模擬追蹤數。
class CircleProfileCard {
  const CircleProfileCard({
    required this.author,
    this.bio,
    this.followers = 0,
  });

  final CircleAuthor author;
  final String? bio;
  final int followers;

  static CircleProfileCard? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final author = CircleAuthor.fromJson(raw['author']);
    if (author == null) return null;
    return CircleProfileCard(
      author: author,
      bio: _nonEmptyString(raw['bio']),
      followers: _nonNegativeInt(raw['followers']),
    );
  }
}

/// 回覆分頁的一則：這位的留言，加上它留在哪一則貼文底下。
class CircleProfileReply {
  const CircleProfileReply({
    required this.comment,
    required this.postKey,
    required this.postAuthor,
    required this.postBody,
  });

  final CircleComment comment;
  final String postKey;
  final CircleAuthor postAuthor;
  final String postBody;

  static CircleProfileReply? fromJson(Object? raw, {int likesReadAt = 0}) {
    if (raw is! Map || raw['kind'] != 'reply') return null;
    final comment =
        CircleComment.fromJson(raw['comment'], likesReadAt: likesReadAt);
    final post = raw['post'];
    if (comment == null || post is! Map) return null;
    final postKey = _nonEmptyString(post['key']);
    final postAuthor = CircleAuthor.fromJson(post['author']);
    final postBody = _nonEmptyString(post['body']);
    if (postKey == null || postAuthor == null || postBody == null) return null;
    return CircleProfileReply(
      comment: comment,
      postKey: postKey,
      postAuthor: postAuthor,
      postBody: postBody,
    );
  }
}

/// 個人頁的一頁（規格 8.5 的 `practice_circle_profile`）。貼文分頁用 [posts]，回覆分頁用
/// [replies]；另一個是空的。
class CircleProfilePage {
  const CircleProfilePage({
    required this.card,
    required this.tab,
    this.posts = const <CirclePost>[],
    this.replies = const <CircleProfileReply>[],
    this.nextCursor,
  });

  final CircleProfileCard card;
  final CircleProfileTab tab;
  final List<CirclePost> posts;
  final List<CircleProfileReply> replies;
  final String? nextCursor;

  /// 卡片壞掉、`items` 不是陣列、游標型別不對：整份壞掉，回 null。單則壞掉只丟那一則，
  /// 重複的鍵只留第一則。
  static CircleProfilePage? fromJson(
    Map<Object?, Object?> raw,
    CircleProfileTab tab, {
    int likesReadAt = 0,
  }) {
    final card = CircleProfileCard.fromJson(raw['profile']);
    final itemsRaw = raw['items'];
    final cursorRaw = raw['nextCursor'];
    if (card == null || itemsRaw is! List || !_isValidCursor(cursorRaw)) {
      return null;
    }
    final seen = <String>{};
    final posts = <CirclePost>[];
    final replies = <CircleProfileReply>[];
    for (final item in itemsRaw) {
      if (tab == CircleProfileTab.posts) {
        final post = CirclePost.fromJson(item, likesReadAt: likesReadAt);
        if (post != null && seen.add(post.key)) posts.add(post);
      } else {
        final reply = CircleProfileReply.fromJson(item, likesReadAt: likesReadAt);
        if (reply != null && seen.add(reply.comment.key)) replies.add(reply);
      }
    }
    return CircleProfilePage(
      card: card,
      tab: tab,
      posts: List.unmodifiable(posts),
      replies: List.unmodifiable(replies),
      nextCursor: cursorRaw as String?,
    );
  }
}

/// 按讚的時鐘（PR-8a）：只增不減。每一輪按讚結束、每一次送出生活圈的讀取，都拿一個新的
/// 值（[tick]）；讀到的貼文與留言帶著它（[CirclePost.likesReadAt]、
/// [CircleComment.likesReadAt]）。畫面就分得出這份資料是在那一輪結束之前還是之後讀的：
/// 之後才送出的讀取，server 一定已經寫完那一輪（預審 P2：比值猜新舊，會把另一個畫面較舊的
/// 資料當成較新）。每次讀取的值都不一樣、照送出的先後排：兩份讀取回來的順序顛倒時，也分得
/// 出哪一份比較新（#153 主審 P2）。換帳號也不歸零：只拿來比先後。
abstract final class CircleLikesClock {
  static int _now = 0;

  /// 現在的值（最後一次 [tick] 拿到的）。
  static int get now => _now;

  /// 一輪按讚結束、或送出一次讀取時呼叫，回傳一個比之前都大的值。
  static int tick() => ++_now;
}

/// 按讚的對象（規格 7.1 的 `targetKind`）。分支節點（AI 給你的回覆）等留言上線再加。
enum CircleLikeTargetKind {
  post('post'),
  comment('comment');

  const CircleLikeTargetKind(this.wireName);

  /// 送給 server 的值。
  final String wireName;
}

/// 一次按讚或取消讚的結果。
enum CircleLikeStatus {
  /// server 照做了（或本來就是這個狀態）；[CircleLikeResult.liked] 是 server 說的現況。
  ok,

  /// 今天按讚到上限（server 回 200 `capped: true`，不是 429）：沒有按到。
  capped,

  /// 按太快（429 `MODEL_RATE_LIMITED`）。按讚的 429 一律當成這個，絕不當成付費牆。
  rateLimited,

  /// 這則看不到了（404）。
  notFound,

  /// server 沒開按讚（400 `invalid_mode`）。
  unavailable,

  /// 其他失敗（500、連線、回應壞掉）。
  failed,
}

class CircleLikeResult {
  const CircleLikeResult(this.status, {this.liked = false});

  final CircleLikeStatus status;

  /// [CircleLikeStatus.ok] 時 server 說的現況；其他狀態沒有意義。
  final bool liked;
}
