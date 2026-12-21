// 「她們的動態」生活圈 feed 的資料（display-only，唯讀）。
//
// 唯一真相源是 Edge `practice-chat` 的 `mode: practice_circle_feed`（規格 8.4）。
// 跟 [PracticeMomentPost] 同一套原則：
// - 壞掉的一則只丟那一則，不讓整頁消失。
// - 認不得的值一律降級：頭像退回字加漸層、圖退回純文字、不認得的 kind 整則略過。
// - client 不自己判斷誰看得到：只顯示抽到的她、7 天範圍、過濾都由 server 裁決。
//
// 寫入有按讚（PR-8a，`mode: practice_circle_like`，規格 7.1）、留言（PR-8b，
// `mode: practice_circle_reply`，規格 7.2），以及回報與靜音（PR-8d，`mode: practice_circle_report`，
// 規格 8.5 末的 PR-7d 與 PR-7f 定案）。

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

/// [_authorKindOf] 的反向：存回手機快照用（[CirclePost.toJson]）。
String _authorKindWireName(CircleAuthorKind kind) => switch (kind) {
      CircleAuthorKind.her => 'her',
      CircleAuthorKind.passerby => 'passerby',
      CircleAuthorKind.city => 'city',
    };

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

/// [_argbOf] 的反向：ARGB 整數 → `#RRGGBB`（透明度本來就固定不透明）。
String _hexColorOf(int argb) =>
    '#${(argb & 0xFFFFFF).toRadixString(16).padLeft(6, '0').toUpperCase()}';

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

  /// 跟 server 一樣的格式，[fromJson] 讀得回同一份（手機快照用，載入優化規格 v2 第 4.1 節）。
  Map<String, Object?> toJson() => {
        'assetId': assetId,
        'glyph': glyph,
        'a': _hexColorOf(colorA),
        'b': _hexColorOf(colorB),
      };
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

  /// 跟 server 一樣的格式，[fromJson] 讀得回同一份（手機快照用）。
  Map<String, Object?> toJson() => {
        'kind': _authorKindWireName(kind),
        'id': id,
        'displayName': displayName,
        'handle': handle,
        'avatar': avatar?.toJson(),
        'canDm': canDm,
      };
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

  /// 跟 server 一樣的格式，[fromJson] 讀得回同一份（手機快照用）。[likesReadAt] 不存：讀回來是 0，
  /// 當成很舊，不會蓋掉比它新的按讚狀態。
  Map<String, Object?> toJson() => {
        'key': key,
        'n': n,
        'parentN': parentN,
        'author': author.toJson(),
        'body': body,
        'postedAt': postedAt.toUtc().toIso8601String(),
        'likes': likes,
        'likedByMe': likedByMe,
      };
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
    this.canReply = false,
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

  /// 這則現在收不收留言（feed 的 7 天內、作者沒被你靜音）。server 的留言旗標開著才帶這個鍵，
  /// 關著時沒有＝false（規格 7.2 末的 PR-7b 定案）。
  final bool canReply;

  /// 這份資料是在 [CircleLikesClock] 走到多少時送出讀取的（0＝不知道，當成很舊）。
  final int likesReadAt;
  final CircleThreadStatus threadStatus;
  final List<CircleComment> preview;

  /// 爆文的梗圖（`viral_01`…）：3:2、圖上有對白，要整張顯示不裁切（4A.9）。
  bool get hasViralImage =>
      imageId != null && RegExp(r'^viral_\d{2}$').hasMatch(imageId!);

  /// 同一則，換掉預覽（靜音之後就地拿掉被靜音帳號的留言，PR-8d）。其他欄位不動：回覆數照
  /// server 給的，下次讀取才扣掉。
  CirclePost withPreview(List<CircleComment> preview) => CirclePost(
        key: key,
        author: author,
        postedAt: postedAt,
        body: body,
        imageUrl: imageUrl,
        imageId: imageId,
        topicCode: topicCode,
        topicTag: topicTag,
        likes: likes,
        replies: replies,
        likedByMe: likedByMe,
        canLike: canLike,
        canReply: canReply,
        likesReadAt: likesReadAt,
        threadStatus: threadStatus,
        preview: List.unmodifiable(preview),
      );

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
      canReply: raw['canReply'] == true,
      likesReadAt: likesReadAt,
      threadStatus: thread is Map && thread['status'] == 'pending'
          ? CircleThreadStatus.pending
          : CircleThreadStatus.ready,
      preview: List.unmodifiable(preview),
    );
  }

  /// 跟 server 一樣的格式，[fromJson] 讀得回同一份（手機快照用，載入優化規格 v2 第 4.1 節）。只有 App
  /// 認得、畫得出來的欄位：server 多帶的（例如你的分支數 `thread.myBranchCount`）不在這裡。[likesReadAt]
  /// 不存（同 [CircleComment.toJson]）。
  Map<String, Object?> toJson() => {
        'kind': 'post',
        'key': key,
        'author': author.toJson(),
        'postedAt': postedAt.toUtc().toIso8601String(),
        'body': body,
        'imageUrl': imageUrl,
        'imageId': imageId,
        'topicCode': topicCode,
        'topicTag': topicTag,
        'counts': {'likes': likes, 'replies': replies},
        'likedByMe': likedByMe,
        'canLike': canLike,
        'canReply': canReply,
        'thread': {
          'status':
              threadStatus == CircleThreadStatus.pending ? 'pending' : 'ready',
          'preview': [for (final comment in preview) comment.toJson()],
        },
      };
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

  /// 跟 server 一樣的格式，[fromJson] 讀得回同一份（手機快照用）。
  Map<String, Object?> toJson() => {'topic': topic, 'label': label};
}

/// server 開了哪些功能（8.4：App 只顯示 server 說有的功能）。
class CircleFeatures {
  const CircleFeatures({
    this.circle = false,
    this.likes = false,
    this.replies = false,
    this.reports = false,
    this.dmQuote = false,
    this.feedCache = false,
  });

  /// 生活圈本身；不是 true 時 App 退回舊的動態畫面（14.5）。
  final bool circle;

  /// 按讚（`MOMENT_CIRCLE_LIKES_ENABLED`，規格 7.1）：不是 true 時不顯示按讚按鈕，讚數照舊
  /// 只顯示。
  final bool likes;

  /// 留言（`MOMENT_CIRCLE_REPLIES_ENABLED`，規格 7.2）：不是 true 時串詳情沒有回覆框、留言
  /// 沒有回覆按鈕，說明卡照舊用唯讀版的字。
  final bool replies;

  /// 回報與靜音（`MOMENT_CIRCLE_REPORTS_ENABLED`，規格 8.5 末的 PR-7d 定案）：不是 true 時沒有
  /// 「⋯」選單、個人頁沒有靜音、動態沒有「已靜音」的入口。不跟留言或按讚綁在一起。
  final bool reports;

  /// 私訊時帶上貼文引用（之後的 PR）。
  final bool dmQuote;

  /// 首頁存到手機（`MOMENT_CIRCLE_FEED_CACHE`，載入優化規格 v2 第 4.1 節的 PR-10，Bruce 選定沿用這個開關）：
  /// 只有新版讀取的回應會帶。不是 true 時 App 不存，手機上已經有的也刪掉。
  final bool feedCache;

  static CircleFeatures fromJson(Object? raw) {
    if (raw is! Map) return const CircleFeatures();
    return CircleFeatures(
      circle: raw['circle'] == true,
      likes: raw['likes'] == true,
      replies: raw['replies'] == true,
      reports: raw['reports'] == true,
      dmQuote: raw['dmQuote'] == true,
      feedCache: raw['feedCache'] == true,
    );
  }

  /// 跟 server 一樣的格式，[fromJson] 讀得回同一份（手機快照用）。
  Map<String, Object?> toJson() => {
        'circle': circle,
        'likes': likes,
        'replies': replies,
        'reports': reports,
        'dmQuote': dmQuote,
        'feedCache': feedCache,
      };
}

/// 新版讀取的版本（「她們的動態」載入優化規格 4.1）：App 的正式開啟都帶它；server 真的走了新版讀取
/// （先回已經寫好的內容，補生成排到回應之後）才在回應最外層帶回同一個整數。
const int kCircleReadVersion = 2;

/// 補查的等待（規格 4.1、第 5 節）只收這個範圍內的整數毫秒，其他值一律不理。
const int kCircleRefreshAfterMinMs = 3000;
const int kCircleRefreshAfterMaxMs = 12000;

/// 回應最外層的 `readVersion`：要是整數 [kCircleReadVersion] 才算確認了新版讀取；沒帶、字串、別的
/// 數字都當成舊版（舊 server，或 server 的開關關著）。
int? circleReadVersionOf(Object? raw) =>
    raw is int && raw == kCircleReadVersion ? raw : null;

/// 回應最外層的 `refreshAfterMs`：要先確認了新版讀取（[readVersion]），而且是
/// [kCircleRefreshAfterMinMs]–[kCircleRefreshAfterMaxMs] 之間的整數才收；範圍外、小數、字串都當成
/// 沒有（規格 4.1、B07）。
int? circleRefreshAfterMsOf(Object? raw, {required int? readVersion}) {
  if (readVersion != kCircleReadVersion) return null;
  return raw is int &&
          raw >= kCircleRefreshAfterMinMs &&
          raw <= kCircleRefreshAfterMaxMs
      ? raw
      : null;
}

/// 一頁 feed。
class CircleFeedPage {
  const CircleFeedPage({
    required this.items,
    required this.nextCursor,
    required this.trending,
    required this.features,
    this.activityUnread,
    this.readVersion,
    this.refreshAfterMs,
  });

  final List<CirclePost> items;

  /// 下一頁的游標；null＝最近 7 天看完了（或這一頁有一邊讀不到，重新整理再試）。
  final String? nextCursor;
  final List<CircleTrendingTopic> trending;
  final CircleFeatures features;

  /// 活動頁的未讀數（右上角的鈴鐺，8.5 末的 PR-7e 定案）：只有第一頁、留言的旗標開著、server
  /// 讀得到才帶。null＝不知道，不是 0：鈴鐺照原本知道的顯示，不清掉。
  final int? activityUnread;

  /// server 確認了新版讀取時是 [kCircleReadVersion]；舊版回應是 null（[circleReadVersionOf]）。
  final int? readVersion;

  /// 第一頁確實沒有內容、server 也把補文排進了背景時，過多久再純讀一次（毫秒，
  /// [circleRefreshAfterMsOf]）；其他時候都是 null。
  final int? refreshAfterMs;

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
    final readVersion = circleReadVersionOf(raw['readVersion']);
    return CircleFeedPage(
      items: List.unmodifiable(items),
      nextCursor: cursorRaw as String?,
      trending: List.unmodifiable(trending),
      features: CircleFeatures.fromJson(raw['features']),
      activityUnread: _activityUnreadOf(raw['activity']),
      readVersion: readVersion,
      refreshAfterMs: circleRefreshAfterMsOf(
        raw['refreshAfterMs'],
        readVersion: readVersion,
      ),
    );
  }
}

/// `activity: {unread}` 的未讀數：要是不小於 0 的整數，其他（沒帶、形狀不對）都是不知道。
int? _activityUnreadOf(Object? raw) {
  if (raw is! Map) return null;
  final unread = raw['unread'];
  return unread is int && unread >= 0 ? unread : null;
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

/// 分支節點的鍵（`u:{uuid}`，同 server 的 `CIRCLE_NODE_REF_RE`）。
final RegExp _circleNodeKeyPattern = RegExp(
  r'^u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
);

/// 分支節點的鍵：你的回覆與 AI 給你的回覆都是 `u:{小寫 UUID}`。
bool isCircleNodeKey(String key) => _circleNodeKeyPattern.hasMatch(key);

/// 串詳情裡你的分支（規格 8.5 的 `myBranch[]`，7.2 末的 PR-7b 定案）：你的回覆（[mine]），
/// 或 AI 給你的回覆。只有你看得到。
class CircleBranchNode {
  const CircleBranchNode({
    required this.key,
    required this.parentKey,
    required this.mine,
    this.author,
    required this.body,
    required this.postedAt,
    this.likes = 0,
    this.likedByMe = false,
    this.likedBy,
    this.likesReadAt = 0,
  });

  /// `u:{uuid}`：按讚與回覆都用這個鍵。
  final String key;

  /// 回的是哪一則：貼文鍵、全域留言鍵，或另一個分支節點的鍵。
  final String parentKey;

  /// 你的回覆；false＝AI 給你的回覆。
  final bool mine;

  /// AI 的作者卡；你的回覆是 null。
  final CircleAuthor? author;
  final String body;

  /// 你的回覆：送出的時刻；AI 的回覆：出現的時刻。
  final DateTime postedAt;

  /// 你的回覆：有 AI 按讚就是 1；AI 的回覆：你按過讚就是 1。
  final int likes;

  /// AI 的回覆你按過讚沒有（按讚的旗標關著時是 false）；你的回覆一律 false。
  final bool likedByMe;

  /// 你的回覆被哪一位 AI 按了讚（它的回應是按讚時）；沒有是 null。
  final CircleAuthor? likedBy;

  /// 同 [CircleComment.likesReadAt]。
  final int likesReadAt;

  /// 同一則你的回覆，拿掉 AI 按的讚（按讚的帳號被你靜音之後，同 server，PR-8d）。
  CircleBranchNode withoutLikedBy() => CircleBranchNode(
        key: key,
        parentKey: parentKey,
        mine: mine,
        author: author,
        body: body,
        postedAt: postedAt,
        likes: 0,
        likedByMe: likedByMe,
        likesReadAt: likesReadAt,
      );

  static CircleBranchNode? fromJson(Object? raw, {int likesReadAt = 0}) {
    if (raw is! Map) return null;
    final key = _nonEmptyString(raw['key']);
    final parentKey = _nonEmptyString(raw['parentKey']);
    final mine = raw['mine'];
    final body = _nonEmptyString(raw['body']);
    final postedAtRaw = raw['postedAt'];
    final postedAt =
        postedAtRaw is String ? DateTime.tryParse(postedAtRaw) : null;
    if (key == null ||
        !isCircleNodeKey(key) ||
        parentKey == null ||
        mine is! bool ||
        body == null ||
        postedAt == null) {
      return null;
    }
    // AI 的回覆一定要有作者卡；你的回覆不認 server 給的作者（畫面寫「你」）。
    final author = mine ? null : CircleAuthor.fromJson(raw['author']);
    if (!mine && author == null) return null;
    return CircleBranchNode(
      key: key,
      parentKey: parentKey,
      mine: mine,
      author: author,
      body: body,
      postedAt: postedAt.toUtc(),
      likes: _nonNegativeInt(raw['likes']),
      likedByMe: !mine && raw['likedByMe'] == true,
      likedBy: mine ? CircleAuthor.fromJson(raw['likedBy']) : null,
      likesReadAt: likesReadAt,
    );
  }
}

/// 你的分支：接不上的連同底下整串略過，跟全域留言的規則一樣（8.5）。你的回覆只接在貼文、
/// 全域留言或 AI 的回覆底下，AI 的回覆只接在你的回覆底下；鍵重複的只留第一則。順序照 server
/// （照時間）。
List<CircleBranchNode> parseCircleBranch(
  List<Object?> raw, {
  required String postKey,
  required Set<String> commentKeys,
  int likesReadAt = 0,
}) {
  final nodes = <String, CircleBranchNode>{};
  for (final item in raw) {
    final node = CircleBranchNode.fromJson(item, likesReadAt: likesReadAt);
    if (node != null) nodes.putIfAbsent(node.key, () => node);
  }
  // 每個鍵算一次接不接得上；繞圈的壞資料走到第二次就當接不上。
  final attached = <String, bool>{};
  bool attachedOf(CircleBranchNode node, Set<String> visiting) {
    final known = attached[node.key];
    if (known != null) return known;
    if (!visiting.add(node.key)) return false;
    final parentKey = node.parentKey;
    final bool ok;
    if (parentKey == postKey || commentKeys.contains(parentKey)) {
      ok = node.mine;
    } else {
      final parent = nodes[parentKey];
      ok = parent != null &&
          parent.mine != node.mine &&
          attachedOf(parent, visiting);
    }
    return attached[node.key] = ok;
  }

  return List.unmodifiable(
    nodes.values.where((node) => attachedOf(node, <String>{})),
  );
}

/// 今天的留言額度（D7、D8，7.2 末的 PR-7b 定案）：串詳情的 `quota`，送出留言的回應也帶
/// 同一個格式。
class CircleReplyQuota {
  const CircleReplyQuota({
    required this.used,
    required this.limit,
    this.resetsAt,
  });

  /// 今天（台北日）已經送了幾則。
  final int used;

  /// 今天最多幾則（方案由 server 決定）。
  final int limit;

  /// 下一個台北午夜；讀不到是 null。
  final DateTime? resetsAt;

  int get remaining => used >= limit ? 0 : limit - used;

  /// 過了重置時刻（App 開著跨過台北午夜，或手機的時鐘比 server 快）：這是前一天的則數，
  /// 當成不知道，等 server 給新的（PR-8b 預審 P3）。
  bool expiredAt(DateTime now) {
    final reset = resetsAt;
    return reset != null && !now.isBefore(reset);
  }

  /// 用完了：過了重置時刻就不算（[expiredAt]）。
  bool exhaustedAt(DateTime now) => !expiredAt(now) && used >= limit;

  static CircleReplyQuota? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final used = raw['used'];
    final limit = raw['limit'];
    if (used is! int || used < 0 || limit is! int || limit < 1) return null;
    final resetsAtRaw = raw['resetsAt'];
    final resetsAt =
        resetsAtRaw is String ? DateTime.tryParse(resetsAtRaw)?.toUtc() : null;
    return CircleReplyQuota(used: used, limit: limit, resetsAt: resetsAt);
  }

  /// 兩次觀察合成一個：同一天取用掉比較多的（額度只增不減；一樣多時取 [newer]，方案改了
  /// 上限才跟得上）；跨天取比較晚重置的。任一個是 null 就用另一個。
  static CircleReplyQuota? merge(
    CircleReplyQuota? older,
    CircleReplyQuota? newer,
  ) {
    if (older == null) return newer;
    if (newer == null) return older;
    final a = older.resetsAt;
    final b = newer.resetsAt;
    if (a != null && b != null && a != b) return b.isAfter(a) ? newer : older;
    return older.used > newer.used ? older : newer;
  }
}

/// 留言的字數上限（照 Unicode 字元數，同 server 的 `CIRCLE_USER_REPLY_MAX_CHARS`：單一字元的
/// emoji 算一個，國旗與組合的 emoji 算好幾個）。
const int kCircleReplyMaxChars = 140;

/// 留言的字數：去掉頭尾空白之後的字元數（同 server 的 `[...text].length`）。
int circleReplyLength(String raw) => raw.trim().runes.length;

/// 送出前的內文（同 server 的 `circleReplyText`）：去掉頭尾空白後 1–140 字，換行與 tab 以外
/// 的控制字元、落單的代理字元都不收。格式不對回 null。
String? circleReplyText(String raw) {
  final text = raw.trim();
  final runes = text.runes.toList();
  if (runes.isEmpty || runes.length > kCircleReplyMaxChars) return null;
  for (final rune in runes) {
    final control = rune <= 0x08 ||
        rune == 0x0B ||
        rune == 0x0C ||
        (rune >= 0x0E && rune <= 0x1F) ||
        (rune >= 0x7F && rune <= 0x9F);
    // Dart 的 runes 把落單的代理字元原樣交出來。
    final loneSurrogate = rune >= 0xD800 && rune <= 0xDFFF;
    if (control || loneSurrogate) return null;
  }
  return text;
}

/// 串詳情（規格 8.5 的 `practice_circle_thread`）：貼文本身、整串已經到時間的留言；留言的
/// 旗標開著時另有你的分支（[myBranch]）與今天的額度（[quota]）。
class CircleThreadDetail {
  const CircleThreadDetail({
    required this.post,
    required this.comments,
    required this.features,
    this.myBranch = const <CircleBranchNode>[],
    this.quota,
    this.readVersion,
    this.refreshAfterMs,
  });

  final CirclePost post;
  final List<CircleComment> comments;
  final CircleFeatures features;

  /// 你在這一串的回覆與 AI 給你的回覆（8.5）；旗標關著時沒有這個鍵＝空的。
  final List<CircleBranchNode> myBranch;

  /// 今天的留言額度（PR-7e）；沒有這個鍵＝不知道（照常讓使用者送，送出時由 server 擋）。
  final CircleReplyQuota? quota;

  /// server 確認了新版讀取時是 [kCircleReadVersion]；舊版回應是 null（[circleReadVersionOf]）。
  final int? readVersion;

  /// 這一串還在等第一波留言、server 也把補串排進了背景時，過多久再純讀一次（毫秒，
  /// [circleRefreshAfterMsOf]）；其他時候都是 null。
  final int? refreshAfterMs;

  /// 貼文壞掉、`comments` 不是陣列、`myBranch` 有帶卻不是陣列：整份壞掉，回 null（由呼叫端
  /// 當成讀取失敗）。少了你自己的留言會以為沒送出、再送一次（8.5），所以分支壞掉不當成空的。
  static CircleThreadDetail? fromJson(
    Map<Object?, Object?> raw, {
    int likesReadAt = 0,
  }) {
    final post = CirclePost.fromJson(raw['post'], likesReadAt: likesReadAt);
    final commentsRaw = raw['comments'];
    final branchRaw = raw['myBranch'];
    if (post == null ||
        commentsRaw is! List ||
        (branchRaw != null && branchRaw is! List)) {
      return null;
    }
    final comments = parseCircleComments(commentsRaw, likesReadAt: likesReadAt);
    final readVersion = circleReadVersionOf(raw['readVersion']);
    return CircleThreadDetail(
      post: post,
      comments: comments,
      features: CircleFeatures.fromJson(raw['features']),
      myBranch: branchRaw is List
          ? parseCircleBranch(
              branchRaw,
              postKey: post.key,
              commentKeys: {for (final c in comments) c.key},
              likesReadAt: likesReadAt,
            )
          : const <CircleBranchNode>[],
      quota: CircleReplyQuota.fromJson(raw['quota']),
      readVersion: readVersion,
      refreshAfterMs: circleRefreshAfterMsOf(
        raw['refreshAfterMs'],
        readVersion: readVersion,
      ),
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
    this.muted,
  });

  final CircleAuthor author;
  final String? bio;
  final int followers;

  /// 你有沒有靜音這個帳號（PR-7d：回報與靜音的旗標開著才帶）。沒帶或不是 bool 是 null（不知道），
  /// 畫面不顯示靜音的狀態。
  final bool? muted;

  static CircleProfileCard? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final author = CircleAuthor.fromJson(raw['author']);
    if (author == null) return null;
    final muted = raw['muted'];
    return CircleProfileCard(
      author: author,
      bio: _nonEmptyString(raw['bio']),
      followers: _nonNegativeInt(raw['followers']),
      muted: muted is bool ? muted : null,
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

/// 按讚的對象（規格 7.1 的 `targetKind`）。
enum CircleLikeTargetKind {
  post('post'),
  comment('comment'),

  /// 分支節點：AI 給你的回覆（PR-8b）。按讚時要另外帶貼文鍵（server 從鍵看不出來）。
  reply('reply');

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

/// 送出一則留言的結果（規格 7.2 末的 PR-7b 定案）。
enum CircleReplyStatus {
  /// 送出了（或同一個 id 之前就送出了）。
  posted,

  /// 今天的額度用完了（200 `capped: true`，不是 429）：沒有送出。
  capped,

  /// 貼文或回的那一則看不到了（404 `post_not_found`／`parent_not_found`）。
  notFound,

  /// 貼文的作者被你靜音了（409 `author_muted`）。
  authorMuted,

  /// 格式不對（400 `invalid_reply_request`）：同一則再送也一樣。
  invalid,

  /// server 沒開留言（400 `invalid_mode`，或 404 `practice_circle_replies_unavailable`）。
  unavailable,

  /// 不知道有沒有送到（等太久、連線出錯、server 回 2xx 但看不懂）：server 可能已經寫了。
  /// App 分不出沒連上與連線中途斷掉，連線出錯都算這個。用同一個 id 再送：server 判重，送到過
  /// 的不會重複，也不會再扣額度；之後讀到的分支裡有它就改成送出了（Bruce 2026-12-05 選定）。
  uncertain,

  /// server 明確回失敗（500 等上面沒列的錯誤碼）：用同一個 id 再送。
  failed,
}

class CircleReplyResult {
  const CircleReplyResult(this.status, {this.replyKey, this.quota});

  final CircleReplyStatus status;

  /// [CircleReplyStatus.posted] 時的正式鍵（`u:{replyId}`）。
  final String? replyKey;

  /// 送出或額度用完時 server 給的今天額度；沒有或看不懂是 null。
  final CircleReplyQuota? quota;
}

/// 回報的原因（規格修訂二十二，Bruce 選定的五個；`reason` 照 M2 的 CHECK）。
enum CircleReportReason {
  offensive('offensive', '不舒服或冒犯'),
  sexualOrHarassment('sexual_or_harassment', '色情或騷擾'),

  /// 頭像是帳號的：選這個時回報帳號本身（規格 8.5 末的 PR-7d 定案），不管是從哪一則點進來的。
  avatarRealPerson('avatar_real_person', '頭像像真實人物'),
  misinformation('misinformation', '假消息或誤導'),
  other('other', '其他');

  const CircleReportReason(this.wireName, this.label);

  /// 送給 server 的值。
  final String wireName;

  /// 選單上的字。
  final String label;
}

/// 一次回報的結果（規格 8.5 末的 PR-7d 定案）。
enum CircleReportStatus {
  /// 記下來了；同一個對象、同一個原因之前回報過也算（`duplicate: true` 照樣顯示回報成功）。
  reported,

  /// 今天回報太多次（200 `capped: true`，每個台北日 50 則，不是 429）：沒有記下來。
  capped,

  /// 對象看不到了（404 `target_not_found`）。
  notFound,

  /// 送太快（429 `MODEL_RATE_LIMITED`）。回報的 429 一律當成這個，絕不當成付費牆。
  rateLimited,

  /// server 沒開回報（400 `invalid_mode`，或 404 `practice_circle_reports_unavailable`）。
  unavailable,

  /// 其他失敗（500、格式不對、連線、回應壞掉）。
  failed,
}

/// 靜音的對象：一個帳號（作者 id）或一個話題（領域代碼 `D01`…），一次只改一項（PR-7d）。
class CircleMuteTarget {
  const CircleMuteTarget.author(this.value) : isTopic = false;
  const CircleMuteTarget.topic(this.value) : isTopic = true;

  /// 作者 id 或領域代碼。
  final String value;
  final bool isTopic;

  @override
  bool operator ==(Object other) =>
      other is CircleMuteTarget &&
      other.isTopic == isTopic &&
      other.value == value;

  @override
  int get hashCode => Object.hash(isTopic, value);

  @override
  String toString() =>
      isTopic ? 'CircleMuteTarget.topic($value)' : 'CircleMuteTarget.author($value)';
}

/// 一次靜音或取消靜音的結果（規格 8.5 末的 PR-7d 定案）。
enum CircleMuteStatus {
  /// server 照做了（或本來就是這個狀態）；[CircleMuteResult.muted] 是 server 說的現況。
  ok,

  /// 靜音的帳號滿了（200 `capped: true`，最多 200 個）：沒有靜音。
  capped,

  /// 帳號看不到了（404 `target_not_found`；只有靜音帳號會這樣，取消不看對象）。
  notFound,

  /// 送太快（429 `MODEL_RATE_LIMITED`）。一律當成這個，絕不當成付費牆。
  rateLimited,

  /// server 沒開回報與靜音（400 `invalid_mode`，或 404 `practice_circle_reports_unavailable`）。
  unavailable,

  /// server 明確拒絕、沒有改：只認寫入之前就擋下的這幾種（#241 主審第 1 輪開開關之前要修）：請求格式不對 400
  /// `invalid_report_request`、讀不懂請求本文 400 `invalid_request_body`、沒登入 401、不准 403、太大 413。跟 [failed]
  /// 分開（#239 主審第 1 輪開開關之前第 2 項）。
  rejected,

  /// 不知道成功了沒有（500、連線、回應壞掉，以及上面以外的 4xx，例如 408、499、認不得的 400）：server 可能已經記了。
  failed,
}

class CircleMuteResult {
  const CircleMuteResult(this.status, {this.muted = false});

  final CircleMuteStatus status;

  /// [CircleMuteStatus.ok] 時 server 說的現況；其他狀態沒有意義。
  final bool muted;
}

/// 「已靜音」清單（規格 8.5 末的 PR-7f 定案）：帳號與話題，都是最近靜音的在前。
class CircleMuteList {
  const CircleMuteList({
    this.authors = const <CircleAuthor>[],
    this.topics = const <CircleTrendingTopic>[],
  });

  /// 作者卡，跟動態每一則的 `author` 同一個形。不在名冊的帳號 server 不列。
  final List<CircleAuthor> authors;

  /// 話題，跟熱門話題同一個形（`topic` 是領域代碼，`label` 是話題名）。
  final List<CircleTrendingTopic> topics;

  bool get isEmpty => authors.isEmpty && topics.isEmpty;

  /// `authors` 或 `topics` 不是陣列：整份壞掉，回 null。單筆壞掉只丟那一筆，重複的只留第一筆。
  static CircleMuteList? fromJson(Map<Object?, Object?> raw) {
    final authorsRaw = raw['authors'];
    final topicsRaw = raw['topics'];
    if (authorsRaw is! List || topicsRaw is! List) return null;
    final seenAuthors = <String>{};
    final authors = <CircleAuthor>[];
    for (final item in authorsRaw) {
      final author = CircleAuthor.fromJson(item);
      if (author != null && seenAuthors.add(author.id)) authors.add(author);
    }
    final seenTopics = <String>{};
    final topics = <CircleTrendingTopic>[];
    for (final item in topicsRaw) {
      final topic = CircleTrendingTopic.fromJson(item);
      if (topic != null && seenTopics.add(topic.topic)) topics.add(topic);
    }
    return CircleMuteList(
      authors: List.unmodifiable(authors),
      topics: List.unmodifiable(topics),
    );
  }

  /// 拿掉一個帳號（取消靜音成功之後）。
  CircleMuteList withoutAuthor(String authorId) => CircleMuteList(
        authors: List.unmodifiable(authors.where((a) => a.id != authorId)),
        topics: topics,
      );

  /// 拿掉一個話題（取消靜音成功之後）。
  CircleMuteList withoutTopic(String topic) => CircleMuteList(
        authors: authors,
        topics: List.unmodifiable(topics.where((t) => t.topic != topic)),
      );
}
