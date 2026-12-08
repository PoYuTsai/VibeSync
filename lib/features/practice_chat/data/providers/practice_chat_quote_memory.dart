// 生活圈私訊引用的記憶（規格 9.2 第 2、6 點，PR-9c）。
//
// 「這一場回的是哪則貼文」只記在 App 開著的時候：不進 Hive、不進資料庫，重開 App 就不見。
// 聊天的 controller 是 autoDispose，沒人看著時離開聊天畫面就收掉（圖鑑頁一直看著它時不收）；
// 這份放在 controller 外面，離開再回來同一場時，之後的每一則照樣帶同一個引用（不帶 fresh），
// 引用卡也還在原位。還沒送出的引用列不記：離開那一頁就丟（controller 的 leaveCircleQuote）。
// 以場次 id 為鍵：重新開始是新的一場，不沿用。付費續聊同一位也是新的一場，但對話框裡
// 還是上一輪的訊息，所以上一輪的引用卡跟著過去（回過的那則不跟，新的一輪重新算）。
import '../../domain/entities/practice_chat_quote.dart';

class PracticeChatQuoteMemoryEntry {
  const PracticeChatQuoteMemoryEntry({
    required this.sentRef,
    required this.cards,
    this.roundStart = 0,
  });

  /// 這一場已經回過的那則貼文的鍵（最後送出的那一則）；續聊同一位只帶上一輪的卡、
  /// 這一輪還沒回過貼文時是 null。
  final String? sentRef;

  /// 引用卡：訊息的位置 → 那則貼文。
  final Map<int, PracticeChatQuote> cards;

  /// 這一段從第幾則訊息開始（付費續聊同一位時，前面是上一段的訊息與卡）。
  final int roundStart;
}

class PracticeChatQuoteMemory {
  /// 最多記幾場：只給 App 開著的這一段用，不需要更多。
  static const int maxSessions = 20;

  final Map<String, PracticeChatQuoteMemoryEntry> _bySession = {};

  PracticeChatQuoteMemoryEntry? entryFor(String sessionId) =>
      _bySession[sessionId];

  /// 回貼文的那則送出、而且這一輪已經存好之後才記；付費續聊同一位時記上一輪的卡。
  void record(
    String sessionId, {
    required String? sentRef,
    required Map<int, PracticeChatQuote> cards,
    int roundStart = 0,
  }) {
    _bySession.remove(sessionId);
    _bySession[sessionId] = PracticeChatQuoteMemoryEntry(
      sentRef: sentRef,
      cards: Map.unmodifiable(cards),
      roundStart: roundStart,
    );
    while (_bySession.length > maxSessions) {
      _bySession.remove(_bySession.keys.first);
    }
  }
}
