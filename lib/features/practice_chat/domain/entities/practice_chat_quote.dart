// 生活圈的私訊引用（規格 9.2，PR-9c）：他在動態上看到她的貼文，按 ✈︎ 私訊她時帶著的
// 那一則。
//
// 只活在 App 開著的時候（記憶體）：不進對話紀錄、不進資料庫，重開 App 就不見（9.2 第 2 點）。
// 唯一存下來的是鍵：教練提示的存檔（`PracticePendingHint` 的 `quote`，加密的設定 box）記著
// 那一發用的是哪則（`鍵` 或 `鍵|fresh`），用來判斷預先產生的提示能不能沿用。
// 伺服器不信 App 給的內容，每一輪只拿鍵自己重查（9a、9b）；這裡帶的內文、圖與時間只給
// 引用列、引用卡與貼文預覽用。
import 'practice_circle_feed.dart';
import 'practice_moment_image.dart';
import 'practice_moment_relative_time.dart';

/// 她的貼文鍵 `g:{profileId}:{YYYY-MM-DD}:{0|1}`（5.1；同 server `circleAuthorOfKey`）。
final RegExp _herPostKeyPattern =
    RegExp(r'^g:([a-z0-9_]+):(\d{4})-(\d{2})-(\d{2}):[01]$');

/// server `validate.ts` 的 `MAX_QUOTED_MOMENT_REF_LEN`。
const int kPracticeChatQuoteKeyMaxLength = 80;

/// 鍵是她的貼文時回她的 profileId；路人、城市帳號的貼文（`c:`）、格式不對、日期不是真的
/// 日期都回 null。
String? herProfileIdOfPostKey(String key) {
  if (key.length > kPracticeChatQuoteKeyMaxLength) return null;
  final match = _herPostKeyPattern.firstMatch(key);
  if (match == null) return null;
  final year = int.parse(match.group(2)!);
  final month = int.parse(match.group(3)!);
  final day = int.parse(match.group(4)!);
  final date = DateTime.utc(year, month, day);
  if (date.year != year || date.month != month || date.day != day) return null;
  return match.group(1);
}

class PracticeChatQuote {
  const PracticeChatQuote({
    required this.postKey,
    required this.profileId,
    required this.body,
    required this.postedAt,
    this.imageUrl,
    this.imageId,
    this.owner,
  });

  /// 她那則貼文的鍵，也就是請求帶的 `quotedMomentRef`。
  final String postKey;

  /// 鍵裡的她；只能用在跟她的這場聊天。
  final String profileId;

  final String body;
  final DateTime postedAt;
  final String? imageUrl;

  /// 她的配圖 id（圖鑑照片或情境圖）；生成配圖不合法時的備援，同動態她的貼文。
  final String? imageId;

  /// 按 ✈︎ 的時候畫面上那份動態是哪個帳號讀的（#243）。聊天頁接手時，練習室資料的主人（關卡放行的那一個，
  /// 就是現在登入的人）不是他就不帶這則、照一般進來。只在 App 裡用，不送給伺服器。
  final String? owner;

  /// 引用列的小圖與貼文預覽的圖：同動態她的貼文（合法的生成配圖 URL → 圖鑑照片或情境圖
  /// → null＝純文字）。
  MomentImageSource? get imageSource {
    final url = resolveMomentImageUrl(imageUrl);
    if (url != null) return MomentRemoteImage(url);
    return resolveMomentImage(imageId);
  }

  /// 只收她的貼文：作者是她、鍵是 `g:` 而且鍵裡的她就是作者。路人、城市帳號的貼文不能
  /// 私訊（9.3），鍵對不上也一樣，回 null（照舊私訊她、不帶引用）。[owner] 是畫面上那份動態是哪個
  /// 帳號讀的（[PracticeChatQuote.owner]）。
  static PracticeChatQuote? fromCirclePost(
    CirclePost post, {
    required String? owner,
  }) {
    if (post.author.kind != CircleAuthorKind.her) return null;
    final profileId = herProfileIdOfPostKey(post.key);
    if (profileId == null || profileId != post.author.id) return null;
    if (post.body.trim().isEmpty) return null;
    return PracticeChatQuote(
      postKey: post.key,
      profileId: profileId,
      body: post.body,
      postedAt: post.postedAt,
      imageUrl: post.imageUrl,
      imageId: post.imageId,
      owner: owner,
    );
  }

  @override
  bool operator ==(Object other) =>
      other is PracticeChatQuote &&
      other.postKey == postKey &&
      other.profileId == profileId &&
      other.body == body &&
      other.postedAt == postedAt &&
      other.imageUrl == imageUrl &&
      other.imageId == imageId &&
      other.owner == owner;

  @override
  int get hashCode => Object.hash(
        postKey,
        profileId,
        body,
        postedAt,
        imageUrl,
        imageId,
        owner,
      );
}

/// 引用列與引用卡的時間：當天照動態的寫法（「剛剛」「N 分鐘前」「N 小時前」），之後一律
/// 「N 天前」（9.2：「3 天前」）。看日曆日（台灣沒有日光節約，算法同動態）。
String quoteRelativeLabel(DateTime postedAt, DateTime now) {
  final local = postedAt.toLocal();
  final localNow = now.toLocal();
  final dayGap = DateTime.utc(localNow.year, localNow.month, localNow.day)
      .difference(DateTime.utc(local.year, local.month, local.day))
      .inDays;
  if (dayGap <= 0) return momentRelativeLabel(postedAt, now);
  return '$dayGap 天前';
}
