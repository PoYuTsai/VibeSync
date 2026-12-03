// 生活圈的按讚（規格 7.1、14.3，PR-8a）。
//
// 同一則貼文可能同時出現在動態、串詳情、個人頁：這裡是三個畫面共用的一份「我按的」，
// 畫面顯示時疊在 server 給的資料上（[CircleLikesState.likedFor]、[CircleLikesState.likesFor]）。
// - 樂觀更新：一按就變，server 回來不對再回滾到 server 最後確認的狀態。
// - 同一個對象排隊送：一次只有一個請求在路上；按的期間又按，等前一個回來再送最後想要的
//   狀態，中間的來回不送。server 的按讚要先讀再寫、取消直接寫，同時送可能顛倒順序。
// - 綁帳號：換帳號或登出就整份清空，路上的請求回來也不寫進新帳號的狀態。
// - server 的資料比我們按的時候新（重整後 likedByMe 變了），就以 server 為準。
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
    required this.baseline,
    required this.liked,
    required this.pending,
  });

  /// 第一次按下去時畫面拿到的 server 值。之後畫面拿到的 server 值跟它不一樣，代表 server
  /// 的資料已經比我們按的時候新，以 server 為準。
  final bool baseline;

  /// 畫面該顯示的：樂觀的，或 server 確認過的。
  final bool liked;

  /// 還有請求在路上（或排著隊）。
  final bool pending;
}

class CircleLikesState {
  const CircleLikesState({
    this.owner,
    this.entries = const <String, CircleLikeEntry>{},
  });

  /// 這份狀態是哪個帳號的；null＝未登入（按讚不送）。
  final String? owner;
  final Map<String, CircleLikeEntry> entries;

  /// 畫面該顯示的按讚狀態。
  bool likedFor(String key, {required bool serverLiked}) {
    final entry = entries[key];
    if (entry == null) return serverLiked;
    if (!entry.pending && serverLiked != entry.baseline) return serverLiked;
    return entry.liked;
  }

  /// 畫面該顯示的讚數。server 的讚數在他按過讚時已經含他自己那一個，換成現在顯示的狀態。
  int likesFor(
    String key, {
    required bool serverLiked,
    required int serverLikes,
  }) {
    final others = serverLikes - (serverLiked ? 1 : 0);
    final liked = likedFor(key, serverLiked: serverLiked);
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

  /// 按一下：畫面立刻換成相反的狀態，再排隊送給 server。[serverLiked] 是畫面拿到的
  /// server 值（`likedByMe`）。回傳要給使用者看的提示（null＝不用提示）；同一個對象已經
  /// 在送的時候，這次按的會併進正在送的那一輪，提示由第一次按的那一個回傳。
  Future<CircleLikeFeedback?> toggle({
    required String targetKey,
    required CircleLikeTargetKind kind,
    required bool serverLiked,
  }) async {
    if (state.owner == null) return null;
    final generation = _generation;
    final current = state.likedFor(targetKey, serverLiked: serverLiked);
    final existing = state.entries[targetKey];
    // 這一輪還在送（送的期間又按）就沿用第一次按的時候畫面拿到的 server 值；不然用這次的。
    final baseline =
        existing != null && existing.pending ? existing.baseline : serverLiked;
    final running = _inFlight.contains(targetKey);
    if (!running) _confirmed[targetKey] = current;
    _desired[targetKey] = !current;
    _put(
      targetKey,
      CircleLikeEntry(baseline: baseline, liked: !current, pending: true),
    );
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
              )
              .timeout(ref.read(circleLikeRequestTimeoutProvider));
        } on TimeoutException {
          result = const CircleLikeResult(CircleLikeStatus.failed);
        }
        // 等的期間換了帳號：這個結果不屬於現在的帳號。
        if (generation != _generation) return null;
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
        baseline: state.entries[targetKey]?.baseline ?? baseline,
        liked: confirmed,
        pending: false,
      ),
    );
    return feedback;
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
