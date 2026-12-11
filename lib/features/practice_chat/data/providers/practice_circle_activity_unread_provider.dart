// 生活圈鈴鐺的未讀數（規格 8.5 末的 PR-7e 定案；App 在 PR-8c）。
//
// 鈴鐺顯示的數字，動態與活動頁共用一份：
// - 動態的第一頁帶 `activity.unread` 時更新；沒帶是不知道，不當成 0（照舊顯示上一次知道的）。
// - 打開活動頁、server 說已讀記下來了（`seen: true`）才歸零。
// - 綁登入者，換帳號或登出就變回不知道。
// - 只收比目前的數字新的：動態每次送出第一頁、活動頁每次送出標已讀都拿一個號碼，回來的號碼不比
//   目前的數字新就不收。比標已讀早送出、晚回來的動態讀取，不會把標已讀之前的數字蓋回去；已讀晚
//   回來時，比它晚送出、帶了未讀數的動態讀取已經先回來了，也不會把那個新數字清成 0（#162 主審
//   P2）；比它晚送出的讀取沒帶未讀數（不知道）時照樣歸零。兩次讀取先後顛倒回來時，不會退回比較
//   舊的那一次（[PracticeCircleActivityUnreadNotifier.observe]）。
// - 換帳號、登出，或登出再登入同一個帳號時，之前發出的號碼全部作廢（#162 主審 P2）。
//
// 同一份也記著目前帳號的留言開著沒有（動態第一頁的 `features.replies`），規則同數字：活動頁只在
// 知道開著時才讀（#162 主審 P1）。動態翻頁、活動頁的讀取回來說生活圈或留言沒開，也記成沒開
// （#162 修正的預審 P3）。回報與靜音開著沒有（`features.reports`）也一樣記：「已靜音」頁只在
// 知道開著時才讀（PR-8d，同 #162 主審 P1）。私訊引用開著沒有（`features.dmQuote`）也一樣記：
// 個人頁的回應沒有 features，個人頁的貼文按 ✈︎ 時看這一項決定帶不帶那則貼文（PR-9c）。動態的第一頁、
// 翻頁與串詳情回來都記，以最新送出的那次為準；動態與串詳情的 ✈︎、聊天也都看這一項（#173 主審第 1 輪
// P2）。
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'practice_chat_providers.dart';

class CircleActivityUnreadState {
  const CircleActivityUnreadState({
    this.owner,
    this.unread,
    this.replies,
    this.reports,
    this.dmQuote,
  });

  /// 這份數字是哪個帳號的；null＝未登入。
  final String? owner;

  /// 活動頁的未讀數；null＝不知道（還沒讀到動態的第一頁，或 server 這次沒帶）。
  final int? unread;

  /// 這個帳號的留言開著沒有：送出得最晚、已經回來的那一次讀取說的。動態的第一頁看
  /// `features.replies`（生活圈關著算沒開）；動態翻頁、活動頁的讀取回來說生活圈或留言沒開，也記成
  /// 沒開。null＝不知道（這次登入還沒讀到動態的第一頁，例如直接打開活動頁的網址）。活動頁只在 true
  /// 時才讀。
  final bool? replies;

  /// 這個帳號的回報與靜音開著沒有，規則同 [replies]：動態的第一頁看 `features.reports`（生活圈
  /// 關著算沒開）；動態翻頁回來說生活圈關了、「已靜音」頁的讀取回來說沒開，也記成沒開。活動頁的
  /// 讀取不拿來記這一項（它的第一頁另外看 `features.reports`，決定疊不疊這次的靜音）。null＝不知道。
  /// 「已靜音」頁只在 true 時才讀（PR-8d）。
  final bool? reports;

  /// 這個帳號的私訊引用開著沒有：最新送出、已經回來的那次動態（第一頁或翻頁）或串詳情的讀取說的
  /// `features.dmQuote`（生活圈關著算沒開）。null＝不知道，當成沒開。動態、串詳情與個人頁的貼文按
  /// ✈︎ 時只在 true 時帶那則貼文；明說 false 時聊天拿掉這一場帶過的引用，之後都不帶（PR-9c；#173 主審
  /// 第 1 輪 P2：翻頁與串詳情也算，翻到下一頁說關了就是關了）。
  final bool? dmQuote;
}

class PracticeCircleActivityUnreadNotifier
    extends Notifier<CircleActivityUnreadState> {
  /// 發出去的最後一個號碼：動態、串詳情與活動頁每次送出讀取（第一頁或翻頁；活動頁的第一頁就是
  /// 標已讀），都用 [beginRead] 拿一個。
  int _issued = 0;

  /// 目前的數字是哪一個號碼的：號碼不比它大的回應比目前的數字舊，不收。
  int _known = 0;

  /// 目前的留言開關（[CircleActivityUnreadState.replies]）是哪一個號碼的；規則同 [_known]。
  int _repliesKnown = 0;

  /// 目前的回報與靜音開關（[CircleActivityUnreadState.reports]）是哪一個號碼的；規則同 [_known]。
  int _reportsKnown = 0;

  /// 目前的私訊引用開關（[CircleActivityUnreadState.dmQuote]）是哪一個號碼的；規則同 [_known]。
  int _dmQuoteKnown = 0;

  @override
  CircleActivityUnreadState build() {
    // 只在登入者換人（含登出）時重建，數字與兩個開關都變回不知道。
    final owner = ref.watch(
      practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull),
    );
    // 之前發出的號碼全部作廢，之後發的號碼一定比它大。前一個帳號的回應本來就是帳號對不上就不收
    // （[observe]、[markSeen]）；這裡管的是同一個帳號登出再登入：上一次登入還在路上的讀取與已讀
    // 回來時帳號對得上，號碼也不能收（#162 主審 P2）。
    _known = _issued;
    _repliesKnown = _issued;
    _reportsKnown = _issued;
    _dmQuoteKnown = _issued;
    return CircleActivityUnreadState(owner: practiceOwnerId(owner));
  }

  /// 要送出動態、串詳情、活動頁或「已靜音」頁的讀取了（第一頁或翻頁）：拿一個號碼，回來時交給 [observe]
  /// 或 [markSeen]。送出前一刻才拿，號碼的先後就是送出的先後。
  ///
  /// 先讀一次 state：剛換帳號、還沒重建時，讀它會先做完重建，之前的號碼先作廢，新拿的這一個才不會
  /// 跟著作廢（#162 修正的預審 P3）。
  int beginRead() {
    state;
    return ++_issued;
  }

  /// 動態的第一頁回來了。[owner] 是發出這次讀取的帳號，[ticket] 是送出前 [beginRead] 拿的
  /// 號碼，[unread] 是那一頁的 `activity.unread`（沒帶是 null），[replies]、[reports]、[dmQuote]
  /// 是那一頁的 `features.replies`、`features.reports`、`features.dmQuote`（生活圈關著都傳
  /// false）。動態翻頁、活動頁或「已靜音」頁的讀取回來說沒開時，也用它記下沒開；動態翻頁與串詳情
  /// 的私訊引用開著、關著都記（#173 主審第 1 輪 P2）。這次讀取沒說的那一項傳 null（不動它）。
  ///
  /// 帳號對不上（換了帳號）就都不收。號碼不比目前的新也不收：送出之後活動頁標過已讀，這個數字
  /// 可能是標之前的；或比它晚送出的那一次已經先回來了。數字另外是沒帶就不收（不知道不是 0）。
  void observe({
    required String? owner,
    required int? unread,
    required bool? replies,
    bool? reports,
    bool? dmQuote,
    required int ticket,
  }) {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的狀態）。
    final current = state;
    if (practiceOwnerId(owner) == null || current.owner != owner) return;
    var nextReplies = current.replies;
    if (replies != null && ticket > _repliesKnown) {
      _repliesKnown = ticket;
      nextReplies = replies;
    }
    var nextReports = current.reports;
    if (reports != null && ticket > _reportsKnown) {
      _reportsKnown = ticket;
      nextReports = reports;
    }
    var nextDmQuote = current.dmQuote;
    if (dmQuote != null && ticket > _dmQuoteKnown) {
      _dmQuoteKnown = ticket;
      nextDmQuote = dmQuote;
    }
    var nextUnread = current.unread;
    if (unread != null && unread >= 0 && ticket > _known) {
      // 數字一樣也要記下號碼：之後才回來、比它舊的那一次才不會蓋過去。
      _known = ticket;
      nextUnread = unread;
    }
    if (nextUnread == current.unread &&
        nextReplies == current.replies &&
        nextReports == current.reports &&
        nextDmQuote == current.dmQuote) {
      return;
    }
    state = CircleActivityUnreadState(
      owner: current.owner,
      unread: nextUnread,
      replies: nextReplies,
      reports: nextReports,
      dmQuote: nextDmQuote,
    );
  }

  /// 活動頁的標已讀回來了，server 說記下來了（`seen: true`）：數字歸零。[owner] 是打開活動頁
  /// 的帳號，[ticket] 是送出標已讀前 [beginRead] 拿的號碼。
  ///
  /// 換了帳號就不動。號碼不比目前的數字新也不動：比這次標已讀晚送出、帶了未讀數的動態讀取已經
  /// 先回來了，那個數字比較新（例如離開活動頁之後讀到的新回覆），不清成 0，也不讓還在路上、比它
  /// 晚送出的動態讀取作廢（#162 主審 P2）。比它晚送出的讀取沒帶未讀數（不知道）時照樣歸零。已經
  /// 是 0 也照樣記下號碼：比它早送出的動態讀取都不收。
  void markSeen({required String? owner, required int ticket}) {
    final current = state;
    if (practiceOwnerId(owner) == null || current.owner != owner) return;
    if (ticket <= _known) return;
    _known = ticket;
    if (current.unread == 0) return;
    state = CircleActivityUnreadState(
      owner: current.owner,
      unread: 0,
      replies: current.replies,
      reports: current.reports,
      dmQuote: current.dmQuote,
    );
  }
}

/// 鈴鐺的未讀數；綁登入者，換帳號或登出時變回不知道。不 autoDispose：離開動態頁再回來，
/// 鈴鐺照樣顯示上一次知道的數字（動態重抓回來再更新）。
final practiceCircleActivityUnreadProvider = NotifierProvider<
    PracticeCircleActivityUnreadNotifier, CircleActivityUnreadState>(
  PracticeCircleActivityUnreadNotifier.new,
);
