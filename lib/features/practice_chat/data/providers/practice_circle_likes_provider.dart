// 生活圈的按讚（規格 7.1、14.3，PR-8a）。
//
// 同一則貼文可能同時出現在動態、串詳情、個人頁：這裡是三個畫面共用的一份「我按的」，
// 畫面顯示時疊在 server 給的資料上（[CircleLikesState.likedFor]、[CircleLikesState.likesFor]）。
// - 樂觀更新：一按就變，server 回來不對再回滾到 server 最後確認的狀態。
// - 同一個對象排隊送：一次只有一個請求在路上；按的期間又按，等前一個回來再送最後想要的
//   狀態，中間的來回不送。server 的按讚要先讀再寫、取消直接寫，同時送可能顛倒順序。
// - 綁帳號：換帳號或登出就整份清空；路上的請求回來時先確認登入者沒換，才寫入、提示、
//   送排隊的下一個（Riverpod 的重建是延後的，不能只靠重建換世代，預審 P2）。
// - 資料新舊看讀取的時間（[CircleLikesClock]），不看值：一輪結束之後才送出的讀取以 server
//   為準；之前讀的（包括別的畫面留著的舊資料）照我們按的（預審 P2）。
// - 沒按成功的那一筆，之後的讀取會校正（[PracticeCircleLikesNotifier.syncFromRead]，
//   #153 主審 P2）：回滾時不知道 server 到底有沒有寫進去，新讀回來的才知道；校正共用的
//   那一筆，還留著舊資料的畫面才跟新畫面一樣，下一次按也送對的方向。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../domain/entities/practice_circle_feed.dart';
import 'practice_chat_providers.dart';

/// 一次按讚請求最多等多久；過了當成失敗回滾（server 可能已經寫了，下次重整會對回來）。
const Duration kCircleLikeRequestTimeout = Duration(seconds: 10);

/// 測試可以換短一點的逾時。
final circleLikeRequestTimeoutProvider =
    Provider<Duration>((ref) => kCircleLikeRequestTimeout);

/// 按讚沒有成功時給畫面的提示（Bruce 2026-12-03 選定短的字）。
enum CircleLikeFeedback {
  capped('今天的讚用完了'),
  rateLimited('太快了，稍等一下'),
  notFound('看不到了'),
  failed('沒按成功');

  const CircleLikeFeedback(this.message);

  final String message;
}

/// 一個對象目前的「我按的」。
class CircleLikeEntry {
  const CircleLikeEntry({
    required this.liked,
    required this.pending,
    this.settledAt = 0,
    this.unsure = false,
  });

  /// 畫面該顯示的：樂觀的，或 server 確認過的。
  final bool liked;

  /// 還有請求在路上（或排著隊）。
  final bool pending;

  /// 最後一輪結束時 [CircleLikesClock] 的值；被讀取校正過的話，是那次讀取的值。讀取時間
  /// 不早於它的資料，server 已經寫完這一輪，以 server 為準。
  final int settledAt;

  /// 最後一輪沒按成功（逾時、連線斷了、server 拒絕或回應壞掉）：回滾到最後確認的狀態，
  /// 但 server 現在是哪個狀態不確定（回應掉了的話，其實寫進去了）。之後才送出的讀取會用
  /// server 的值校正它（[PracticeCircleLikesNotifier.syncFromRead]）。按成功的不校正：
  /// server 讀「按過哪些」太慢或讀不到時會全部回沒按，不讓它擴散到別的畫面（Bruce 2026-12-03 選定）。
  final bool unsure;
}

/// 一次讀取裡的一則：鍵、server 說我按過沒、這次讀取的 [CircleLikesClock] 值。
typedef CircleLikeRead = ({String key, bool liked, int readAt});

/// 一次讀取回來的貼文（含預覽的留言）、留言與 AI 給你的回覆，交給
/// [PracticeCircleLikesNotifier.syncFromRead]。你自己的回覆不算：它的讚是 AI 按的，你不能按。
Iterable<CircleLikeRead> circleLikeReads({
  Iterable<CirclePost> posts = const [],
  Iterable<CircleComment> comments = const [],
  Iterable<CircleBranchNode> branch = const [],
}) sync* {
  for (final post in posts) {
    yield (key: post.key, liked: post.likedByMe, readAt: post.likesReadAt);
    yield* _commentReads(post.preview);
  }
  yield* _commentReads(comments);
  for (final node in branch) {
    if (node.mine) continue;
    yield (key: node.key, liked: node.likedByMe, readAt: node.likesReadAt);
  }
}

Iterable<CircleLikeRead> _commentReads(Iterable<CircleComment> comments) =>
    comments
        .map((c) => (key: c.key, liked: c.likedByMe, readAt: c.likesReadAt));

class CircleLikesState {
  const CircleLikesState({
    this.owner,
    this.entries = const <String, CircleLikeEntry>{},
  });

  /// 這份狀態是哪個帳號的；null＝未登入（按讚不送）。
  final String? owner;
  final Map<String, CircleLikeEntry> entries;

  /// 畫面該顯示的按讚狀態。[serverLiked] 與 [readAt] 是畫面這份資料的 `likedByMe` 與
  /// `likesReadAt`。
  bool likedFor(
    String key, {
    required bool serverLiked,
    required int readAt,
  }) {
    final entry = entries[key];
    if (entry == null) return serverLiked;
    // 還在送：照我們按的。這一輪結束之後才讀的資料：server 已經寫完，以它為準。
    if (!entry.pending && readAt >= entry.settledAt) return serverLiked;
    return entry.liked;
  }

  /// 畫面該顯示的讚數。server 的讚數在他按過讚時已經含他自己那一個，換成現在顯示的狀態。
  int likesFor(
    String key, {
    required bool serverLiked,
    required int serverLikes,
    required int readAt,
  }) {
    final others = serverLikes - (serverLiked ? 1 : 0);
    final liked = likedFor(key, serverLiked: serverLiked, readAt: readAt);
    return (others < 0 ? 0 : others) + (liked ? 1 : 0);
  }
}

class PracticeCircleLikesNotifier extends Notifier<CircleLikesState> {
  /// 每次 build（換帳號、登出）就加一：路上的請求回來時世代對不上就丟掉。
  int _generation = 0;

  /// 每個對象最後想要的狀態、server 最後確認的狀態、正在送的對象。
  final Map<String, bool> _desired = {};
  final Map<String, bool> _confirmed = {};
  final Set<String> _inFlight = {};

  @override
  CircleLikesState build() {
    final owner = ref.watch(
      practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull),
    );
    _generation++;
    _desired.clear();
    _confirmed.clear();
    _inFlight.clear();
    return CircleLikesState(owner: owner);
  }

  /// 按一下：畫面立刻換成相反的狀態，再排隊送給 server。[serverLiked] 與 [readAt] 是畫面
  /// 這份資料的 `likedByMe` 與 `likesReadAt`。回傳要給使用者看的提示（null＝不用提示）；
  /// 同一個對象已經在送的時候，這次按的會併進正在送的那一輪，提示由第一次按的那一個回傳。
  /// 分支節點（AI 給你的回覆）要帶它所在的貼文鍵 [postKey]（PR-8b）。
  ///
  /// [owner] 是畫面上這份資料是哪個帳號讀的：現在登入的不是他（按下去之後、畫面重畫之前換了帳號）
  /// 就不改、不送，回 null（#243）。
  Future<CircleLikeFeedback?> toggle({
    required String targetKey,
    required CircleLikeTargetKind kind,
    required bool serverLiked,
    required int readAt,
    required String? owner,
    String? postKey,
  }) async {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的）。
    if (owner == null || state.owner != owner) return null;
    final generation = _generation;
    final current =
        state.likedFor(targetKey, serverLiked: serverLiked, readAt: readAt);
    final running = _inFlight.contains(targetKey);
    if (!running) _confirmed[targetKey] = current;
    _desired[targetKey] = !current;
    // 送的期間一律照我們按的（[CircleLikesState.likedFor]），用不到上一輪的 settledAt。
    _put(targetKey, CircleLikeEntry(liked: !current, pending: true));
    if (running) return null;

    _inFlight.add(targetKey);
    CircleLikeFeedback? feedback;
    try {
      while (_desired[targetKey] != _confirmed[targetKey]) {
        final want = _desired[targetKey]!;
        CircleLikeResult result;
        try {
          result = await ref
              .read(practiceChatApiServiceProvider)
              .setPracticeCircleLike(
                targetKey: targetKey,
                kind: kind,
                liked: want,
                postKey: postKey,
              )
              .timeout(ref.read(circleLikeRequestTimeoutProvider));
        } on TimeoutException {
          result = const CircleLikeResult(CircleLikeStatus.failed);
        }
        // 等的期間換了帳號：這個結果不屬於現在的帳號。換帳號後 Riverpod 要到下一次讀取或
        // 下一個 frame 才重建（沒有畫面在看時更晚），所以先讀 state 把重建做完再比；不然
        // 世代還沒變，前一個帳號的結果會寫進新帳號、排隊的下一個請求也會送出去（預審 P2）。
        if (state.owner != owner || generation != _generation) return null;
        if (result.status == CircleLikeStatus.ok && result.liked == want) {
          _confirmed[targetKey] = want;
          continue;
        }
        // 沒按成功。server 說的跟要的不一樣（不該發生）也算：那就是原本確認的狀態
        // （只在想要的跟確認的不一樣時才送），一樣回滾、不再重送，免得一直打。
        feedback = switch (result.status) {
          CircleLikeStatus.capped => CircleLikeFeedback.capped,
          CircleLikeStatus.rateLimited => CircleLikeFeedback.rateLimited,
          CircleLikeStatus.notFound => CircleLikeFeedback.notFound,
          _ => CircleLikeFeedback.failed,
        };
        // 回滾到 server 最後確認的狀態；這一輪裡後來按的也不送了。
        _desired[targetKey] = _confirmed[targetKey]!;
      }
    } finally {
      if (generation == _generation) _inFlight.remove(targetKey);
    }
    final confirmed = _confirmed.remove(targetKey)!;
    _desired.remove(targetKey);
    _put(
      targetKey,
      CircleLikeEntry(
        liked: confirmed,
        pending: false,
        settledAt: CircleLikesClock.tick(),
        // 有提示＝這一輪最後沒按成功（沒按成功就不再送，所以一定是最後一個結果）。
        unsure: feedback != null,
      ),
    );
    return feedback;
  }

  /// 一次讀取回來時，用它校正沒按成功的那幾筆（[CircleLikeEntry.unsure]，#153 主審 P2）。
  /// [owner] 是發出這次讀取的帳號。
  ///
  /// - 只認同一個帳號、在那一筆之後才送出的讀取（讀取時間比它的 settledAt 新）。校正後
  ///   settledAt 換成這次讀取的值：回來的順序顛倒時，舊的蓋不掉新的；更新的讀取還能再校正
  ///   （逾時的請求沒有取消，可能比這次讀取晚寫進 server）。
  /// - 正在送的不動，那一輪結束時自己會更新；按成功的不動。
  /// - 這一頁畫面要不要用都可以叫：server 當時的狀態是真的，新舊看讀取時間。
  void syncFromRead({
    required String? owner,
    required Iterable<CircleLikeRead> reads,
  }) {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的空狀態）。
    final current = state;
    if (practiceOwnerId(owner) == null || current.owner != owner) return;
    Map<String, CircleLikeEntry>? next;
    for (final read in reads) {
      final entry = (next ?? current.entries)[read.key];
      if (entry == null || entry.pending || !entry.unsure) continue;
      if (read.readAt <= entry.settledAt) continue;
      (next ??= {...current.entries})[read.key] = CircleLikeEntry(
        liked: read.liked,
        pending: false,
        settledAt: read.readAt,
        unsure: true,
      );
    }
    if (next == null) return;
    state = CircleLikesState(
      owner: current.owner,
      entries: Map.unmodifiable(next),
    );
  }

  void _put(String key, CircleLikeEntry entry) {
    state = CircleLikesState(
      owner: state.owner,
      entries: Map.unmodifiable({...state.entries, key: entry}),
    );
  }
}

/// 三個畫面共用的按讚狀態；綁登入者，換帳號或登出時清空。
final practiceCircleLikesProvider =
    NotifierProvider<PracticeCircleLikesNotifier, CircleLikesState>(
  PracticeCircleLikesNotifier.new,
);
