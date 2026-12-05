// 生活圈鈴鐺的未讀數（規格 8.5 末的 PR-7e 定案；App 在 PR-8c）。
//
// 鈴鐺顯示的數字，動態與活動頁共用一份：
// - 動態的第一頁帶 `activity.unread` 時更新；沒帶是不知道，不當成 0（照舊顯示上一次知道的）。
// - 打開活動頁、server 說已讀記下來了（`seen: true`）才歸零。
// - 綁登入者，換帳號或登出就變回不知道。
// - 只收比目前的數字新的：每次動態送出第一頁、每次歸零都拿一個號碼，回來的號碼不比目前
//   的數字新就不收。比歸零早送出、晚回來的不會把標已讀之前的數字蓋回去；兩次讀取先後顛倒
//   回來時，也不會退回比較舊的那一次（[PracticeCircleActivityUnreadNotifier.observe]）。
//
// 同一份也記著目前帳號的留言開著沒有（動態第一頁的 `features.replies`），規則同數字：活動頁只在
// 知道開著時才讀（#162 主審 P1）。
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'practice_chat_providers.dart';

class CircleActivityUnreadState {
  const CircleActivityUnreadState({this.owner, this.unread, this.replies});

  /// 這份數字是哪個帳號的；null＝未登入。
  final String? owner;

  /// 活動頁的未讀數；null＝不知道（還沒讀到動態的第一頁，或 server 這次沒帶）。
  final int? unread;

  /// 這個帳號的留言開著沒有：最新一次動態第一頁的 `features.replies`（生活圈關著算沒開）。
  /// null＝不知道（這次登入還沒讀到動態的第一頁，例如直接打開活動頁的網址）。活動頁只在 true
  /// 時才讀。
  final bool? replies;
}

class PracticeCircleActivityUnreadNotifier
    extends Notifier<CircleActivityUnreadState> {
  /// 發出去的最後一個號碼：動態每次送出第一頁（[beginRead]）、每次歸零（[markSeen]）都加一。
  int _issued = 0;

  /// 目前的數字是哪一個號碼的：號碼不比它大的回應比目前的數字舊，不收。換帳號不用歸零：
  /// 之後發的號碼一定比它大，前一個帳號的回應則是帳號對不上就不收。
  int _known = 0;

  /// 目前的留言開關（[CircleActivityUnreadState.replies]）是哪一個號碼的；規則同 [_known]。
  int _repliesKnown = 0;

  @override
  CircleActivityUnreadState build() {
    // 只在登入者換人（含登出）時重建，數字與留言開關都變回不知道。前一個帳號的讀取回來時，
    // 帳號對不上就不收（[observe]、[markSeen]），所以這裡不用另外處理號碼。
    final owner = ref.watch(
      practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull),
    );
    return CircleActivityUnreadState(owner: practiceOwnerId(owner));
  }

  /// 動態要送出第一頁了：拿一個號碼，回來時連同未讀數交給 [observe]。送出前一刻才拿，號碼
  /// 的先後就是送出的先後。
  int beginRead() => ++_issued;

  /// 動態的第一頁回來了。[owner] 是發出這次讀取的帳號，[ticket] 是送出前 [beginRead] 拿的
  /// 號碼，[unread] 是那一頁的 `activity.unread`（沒帶是 null），[replies] 是那一頁的
  /// `features.replies`（生活圈關著傳 false）。
  ///
  /// 帳號對不上（換了帳號）就都不收。號碼不比目前的新也不收：送出之後活動頁歸零過，這個數字
  /// 可能是標已讀之前的；或比它晚送出的那一次已經先回來了。數字另外是沒帶就不收（不知道不是 0）。
  void observe({
    required String? owner,
    required int? unread,
    required bool replies,
    required int ticket,
  }) {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的狀態）。
    final current = state;
    if (practiceOwnerId(owner) == null || current.owner != owner) return;
    var nextReplies = current.replies;
    if (ticket > _repliesKnown) {
      _repliesKnown = ticket;
      nextReplies = replies;
    }
    var nextUnread = current.unread;
    if (unread != null && unread >= 0 && ticket > _known) {
      // 數字一樣也要記下號碼：之後才回來、比它舊的那一次才不會蓋過去。
      _known = ticket;
      nextUnread = unread;
    }
    if (nextUnread == current.unread && nextReplies == current.replies) return;
    state = CircleActivityUnreadState(
      owner: current.owner,
      unread: nextUnread,
      replies: nextReplies,
    );
  }

  /// 打開活動頁、server 說已讀記下來了（`seen: true`）：數字歸零。[owner] 是打開活動頁
  /// 的帳號；換了帳號就不動。已經是 0 也照樣拿新號碼：在這之前送出的動態讀取都不收。
  void markSeen({required String? owner}) {
    final current = state;
    if (practiceOwnerId(owner) == null || current.owner != owner) return;
    _known = ++_issued;
    if (current.unread == 0) return;
    state = CircleActivityUnreadState(
      owner: current.owner,
      unread: 0,
      replies: current.replies,
    );
  }
}

/// 鈴鐺的未讀數；綁登入者，換帳號或登出時變回不知道。不 autoDispose：離開動態頁再回來，
/// 鈴鐺照樣顯示上一次知道的數字（動態重抓回來再更新）。
final practiceCircleActivityUnreadProvider = NotifierProvider<
    PracticeCircleActivityUnreadNotifier, CircleActivityUnreadState>(
  PracticeCircleActivityUnreadNotifier.new,
);
