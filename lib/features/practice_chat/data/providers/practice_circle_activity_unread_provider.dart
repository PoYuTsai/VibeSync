// 生活圈鈴鐺的未讀數（規格 8.5 末的 PR-7e 定案；App 在 PR-8c）。
//
// 鈴鐺顯示的數字，動態與活動頁共用一份：
// - 動態的第一頁帶 `activity.unread` 時更新；沒帶是不知道，不當成 0（照舊顯示上一次知道的）。
// - 打開活動頁、server 說已讀記下來了（`seen: true`）才歸零。
// - 綁登入者，換帳號或登出就變回不知道。
// - 動態的讀取比歸零早送出、晚回來時不能把舊的數字蓋回去：歸零時加一個世代，送出時記下的
//   世代對不上就不收（[PracticeCircleActivityUnreadNotifier.observe]）。
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'practice_chat_providers.dart';

class CircleActivityUnreadState {
  const CircleActivityUnreadState({this.owner, this.unread});

  /// 這份數字是哪個帳號的；null＝未登入。
  final String? owner;

  /// 活動頁的未讀數；null＝不知道（還沒讀到動態的第一頁，或 server 這次沒帶）。
  final int? unread;
}

class PracticeCircleActivityUnreadNotifier
    extends Notifier<CircleActivityUnreadState> {
  /// 每次歸零就加一。動態的第一頁送出前記下它（[epoch]），回來時對不上就不收：送出之後
  /// 才歸零的話，那次讀到的可能是標已讀之前的數字。
  int _epoch = 0;

  @override
  CircleActivityUnreadState build() {
    // 只在登入者換人（含登出）時重建，數字變回不知道。前一個帳號的讀取回來時，帳號對不上
    // 就不收（[observe]、[markSeen]），所以這裡不用另外加世代。
    final owner = ref.watch(
      practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull),
    );
    return CircleActivityUnreadState(owner: practiceOwnerId(owner));
  }

  /// 現在的世代：動態的第一頁送出前讀，回來時交給 [observe]。
  int get epoch => _epoch;

  /// 動態的第一頁回來了。[owner] 是發出這次讀取的帳號，[epoch] 是送出前讀的 [epoch]，
  /// [unread] 是那一頁的 `activity.unread`（沒帶是 null）。
  ///
  /// 不收的：沒帶數字（不知道不是 0）、帳號對不上（換了帳號）、世代對不上（送出之後
  /// 活動頁歸零過，這個數字可能是標已讀之前的）。
  void observe({
    required String? owner,
    required int? unread,
    required int epoch,
  }) {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的狀態）。
    final current = state;
    if (unread == null || unread < 0) return;
    if (practiceOwnerId(owner) == null || current.owner != owner) return;
    if (epoch != _epoch || current.unread == unread) return;
    state = CircleActivityUnreadState(owner: current.owner, unread: unread);
  }

  /// 打開活動頁、server 說已讀記下來了（`seen: true`）：數字歸零。[owner] 是打開活動頁
  /// 的帳號；換了帳號就不動。
  void markSeen({required String? owner}) {
    final current = state;
    if (practiceOwnerId(owner) == null || current.owner != owner) return;
    _epoch++;
    if (current.unread == 0) return;
    state = CircleActivityUnreadState(owner: current.owner, unread: 0);
  }
}

/// 鈴鐺的未讀數；綁登入者，換帳號或登出時變回不知道。不 autoDispose：離開動態頁再回來，
/// 鈴鐺照樣顯示上一次知道的數字（動態重抓回來再更新）。
final practiceCircleActivityUnreadProvider = NotifierProvider<
    PracticeCircleActivityUnreadNotifier, CircleActivityUnreadState>(
  PracticeCircleActivityUnreadNotifier.new,
);
