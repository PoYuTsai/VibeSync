// 生活圈的留言（規格 7.2、14.3，PR-8b）。
//
// 你在這次使用 App 期間送出的留言：送出中、送出了、沒送出。串詳情把它們疊在 server 給的分支
// （`myBranch`）上：
// - 樂觀插入：按送出就先出現在串裡（送出中），server 確認後標「已送出」。server 的分支裡有同一
//   個鍵（`u:{replyId}`）時，畫面改用 server 的那一則。
// - 沒送出（或不確定有沒有送出）的留在串裡，點一下用同一個 replyId 重送：server 判重，回應掉了
//   也不會重複、不會再扣額度（7.2 末的 PR-7b 定案）。
// - 不是 autoDispose：離開串詳情時，路上的請求照樣回來寫進這裡，再進來看得到結果。
// - 綁帳號：換帳號或登出就整份清空；路上的請求回來時先確認登入者沒換，才寫入（同按讚）。
// - 今天的額度：串詳情讀到的與送出回來的合在一起（[CircleReplyQuota.merge]），回覆框靠它在送出
//   之前就顯示用完了（D8）。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../domain/entities/practice_circle_feed.dart';
import 'practice_chat_providers.dart';

/// 送出一則留言最多等多久；過了當成不知道有沒有送到（[CircleReplyStatus.uncertain]：server
/// 可能已經寫了，重送用同一個 id，不會重複）。
/// server 送出時要讀分支、方案、貼文與串，再寫一筆交易；AI 的回覆在背景生成，不等它。
const Duration kCircleReplyRequestTimeout = Duration(seconds: 16);

/// 測試可以換短一點的逾時。
final circleReplyRequestTimeoutProvider =
    Provider<Duration>((ref) => kCircleReplyRequestTimeout);

/// 沒送出的原因能不能用同一則重送：不知道有沒有送到、server 回失敗、額度用完（過了午夜就能
/// 送）、server 暫時沒開留言可以；看不到了、作者被你靜音、格式不對再送也一樣，只能刪掉。
bool circleReplyRetryable(CircleReplyStatus status) => switch (status) {
      CircleReplyStatus.uncertain ||
      CircleReplyStatus.failed ||
      CircleReplyStatus.capped ||
      CircleReplyStatus.unavailable =>
        true,
      _ => false,
    };

enum CircleOutgoingStatus { sending, sent, failed }

/// 你送出的一則留言（這次使用 App 期間）。
class CircleOutgoingReply {
  const CircleOutgoingReply({
    required this.replyId,
    required this.postKey,
    required this.parentKey,
    required this.body,
    required this.createdAt,
    required this.status,
    this.failure,
  });

  /// App 產生的小寫 UUID；重送用同一個。
  final String replyId;
  final String postKey;

  /// 回的是哪一則：貼文鍵、全域留言鍵，或 AI 給你的回覆的鍵。
  final String parentKey;

  /// 已經去掉頭尾空白、檢查過的內文。
  final String body;

  /// 按下送出的時刻（UTC），畫面照它排、顯示相對時間。
  final DateTime createdAt;
  final CircleOutgoingStatus status;

  /// [CircleOutgoingStatus.failed] 時沒送出的原因（含不知道有沒有送到的
  /// [CircleReplyStatus.uncertain]）。
  final CircleReplyStatus? failure;

  /// 送出後的正式鍵，跟 server 分支裡的同一則一樣。
  String get key => 'u:$replyId';

  bool get canRetry {
    final reason = failure;
    return status == CircleOutgoingStatus.failed &&
        reason != null &&
        circleReplyRetryable(reason);
  }

  CircleOutgoingReply _with({
    required CircleOutgoingStatus status,
    CircleReplyStatus? failure,
  }) {
    return CircleOutgoingReply(
      replyId: replyId,
      postKey: postKey,
      parentKey: parentKey,
      body: body,
      createdAt: createdAt,
      status: status,
      failure: failure,
    );
  }
}

class CircleRepliesState {
  const CircleRepliesState({
    this.owner,
    this.replies = const <String, CircleOutgoingReply>{},
    this.quota,
  });

  /// 這份狀態是哪個帳號的；null＝未登入（留言不送）。
  final String? owner;

  /// replyId → 那一則，照送出的先後。
  final Map<String, CircleOutgoingReply> replies;

  /// 最新的今天額度（串詳情讀到的與送出回來的合在一起）；null＝不知道。
  final CircleReplyQuota? quota;

  /// 這一串的，照送出的先後。
  List<CircleOutgoingReply> forPost(String postKey) => [
        for (final reply in replies.values)
          if (reply.postKey == postKey) reply,
      ];

  /// 回覆框該用的額度：路上還沒回來的先算進去，免得快用完時連按好幾則才發現。回來之後
  /// server 給的則數已經含它，就不再多算；server 的分支裡已經讀到的也不算（[observeQuota]
  /// 會把它標成送出了，PR-8b 預審 P3）。
  CircleReplyQuota? get effectiveQuota {
    final known = quota;
    if (known == null) return null;
    final sending = replies.values
        .where((reply) => reply.status == CircleOutgoingStatus.sending)
        .length;
    if (sending == 0) return known;
    final used = known.used + sending;
    return CircleReplyQuota(
      used: used > known.limit ? known.limit : used,
      limit: known.limit,
      resetsAt: known.resetsAt,
    );
  }
}

class PracticeCircleRepliesNotifier extends Notifier<CircleRepliesState> {
  /// 每次 build（換帳號、登出）就加一：路上的請求回來時世代對不上就丟掉。
  int _generation = 0;

  @override
  CircleRepliesState build() {
    final owner = ref.watch(
      practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull),
    );
    _generation++;
    return CircleRepliesState(owner: owner);
  }

  /// 送出一則新的留言：先放進串裡（送出中），再送給 server。[body] 要是 [circleReplyText]
  /// 檢查過的。回傳這一則的 replyId（畫面拿來捲到它）；未登入回 null，不送。
  String? send({
    required String postKey,
    required String parentKey,
    required String body,
  }) {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的）。
    final owner = practiceOwnerId(state.owner);
    if (owner == null) return null;
    final reply = CircleOutgoingReply(
      replyId: const Uuid().v4().toLowerCase(),
      postKey: postKey,
      parentKey: parentKey,
      body: body,
      createdAt: DateTime.now().toUtc(),
      status: CircleOutgoingStatus.sending,
    );
    _put(reply);
    unawaited(_deliver(reply, owner, _generation));
    return reply.replyId;
  }

  /// 用同一個 replyId 重送沒送出的那一則（只有 [CircleOutgoingReply.canRetry] 的才送）。
  void retry(String replyId) {
    final owner = practiceOwnerId(state.owner);
    final reply = state.replies[replyId];
    if (owner == null || reply == null || !reply.canRetry) return;
    final sending = reply._with(status: CircleOutgoingStatus.sending);
    _put(sending);
    unawaited(_deliver(sending, owner, _generation));
  }

  /// 刪掉沒送出的那一則（只刪手機上的）。送出中、送出了的不刪。
  void discard(String replyId) {
    final reply = state.replies[replyId];
    if (reply == null || reply.status != CircleOutgoingStatus.failed) return;
    state = CircleRepliesState(
      owner: state.owner,
      replies: Map.unmodifiable(
        {...state.replies}..remove(replyId),
      ),
      quota: state.quota,
    );
  }

  /// 串詳情讀到的今天額度（PR-7e）與你在那一串的回覆鍵（[branchKeys]，server 分支裡
  /// `mine` 的那幾則）。[owner] 是發出那次讀取的帳號；換了帳號就不收。
  ///
  /// server 的分支裡已經有的，一定寫進去了：還在路上或逾時的那一則改成送出了。這樣讀回來
  /// 的則數已經含它時不會再多算一次（不然會誤顯示用完），路上的請求晚回來也不再改它
  /// （PR-8b 預審 P3）。
  void observeQuota({
    required String? owner,
    required CircleReplyQuota? quota,
    Iterable<String> branchKeys = const <String>[],
  }) {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的空狀態）。
    final current = state;
    if (practiceOwnerId(owner) == null || current.owner != owner) return;
    final onServer = branchKeys.toSet();
    var replies = current.replies;
    if (onServer.isNotEmpty) {
      var changed = false;
      final next = <String, CircleOutgoingReply>{};
      current.replies.forEach((replyId, reply) {
        if (reply.status != CircleOutgoingStatus.sent &&
            onServer.contains(reply.key)) {
          next[replyId] = reply._with(status: CircleOutgoingStatus.sent);
          changed = true;
        } else {
          next[replyId] = reply;
        }
      });
      if (changed) replies = Map.unmodifiable(next);
    }
    final merged = CircleReplyQuota.merge(current.quota, quota);
    if (identical(replies, current.replies) &&
        identical(merged, current.quota)) {
      return;
    }
    state = CircleRepliesState(
      owner: current.owner,
      replies: replies,
      quota: merged,
    );
  }

  Future<void> _deliver(
    CircleOutgoingReply reply,
    String owner,
    int generation,
  ) async {
    CircleReplyResult result;
    try {
      result = await ref
          .read(practiceChatApiServiceProvider)
          .sendPracticeCircleReply(
            replyId: reply.replyId,
            postKey: reply.postKey,
            parentKey: reply.parentKey,
            body: reply.body,
          )
          .timeout(ref.read(circleReplyRequestTimeoutProvider));
    } on TimeoutException {
      // 等太久：server 可能已經寫了（Bruce 2026-12-05：寫「不確定有沒有送出」）。
      result = const CircleReplyResult(CircleReplyStatus.uncertain);
    }
    // 等的期間換了帳號：這個結果不屬於現在的帳號。先讀 state 把延後的重建做完再比（同按讚，
    // 預審 P2）。
    if (state.owner != owner || generation != _generation) return;
    final current = state.replies[reply.replyId];
    if (current == null || current.status != CircleOutgoingStatus.sending) {
      // 這一則已經不在路上（讀到的分支裡有它，標成送出了）：紀錄不動，server 帶回的額度照樣
      // 合進去。server 讀串詳情時分支與則數是分開查的，那次的則數可能還沒含它（預審第 2 輪
      // P3）。合併只取同一天比較多的，不會往回改。
      final merged = CircleReplyQuota.merge(state.quota, result.quota);
      if (!identical(merged, state.quota)) {
        state = CircleRepliesState(
          owner: state.owner,
          replies: state.replies,
          quota: merged,
        );
      }
      return;
    }
    final next = result.status == CircleReplyStatus.posted
        ? current._with(status: CircleOutgoingStatus.sent)
        : current._with(
            status: CircleOutgoingStatus.failed,
            failure: result.status,
          );
    state = CircleRepliesState(
      owner: state.owner,
      replies: Map.unmodifiable({...state.replies, reply.replyId: next}),
      quota: CircleReplyQuota.merge(state.quota, result.quota),
    );
  }

  void _put(CircleOutgoingReply reply) {
    state = CircleRepliesState(
      owner: state.owner,
      replies: Map.unmodifiable({...state.replies, reply.replyId: reply}),
      quota: state.quota,
    );
  }
}

/// 這次使用 App 期間送出的留言與今天的額度；綁登入者，換帳號或登出時清空。
final practiceCircleRepliesProvider =
    NotifierProvider<PracticeCircleRepliesNotifier, CircleRepliesState>(
  PracticeCircleRepliesNotifier.new,
);
