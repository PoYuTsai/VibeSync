// 生活圈的回報與靜音（規格 8.5 末的 PR-7d、PR-7f 定案；App 在 PR-8d）。
//
// - 靜音：動態、串詳情、個人頁、活動頁共用一份「這次在 App 裡改成功的靜音」
//   （[CircleModerationState.overrides]），畫面顯示時疊在 server 給的資料上：靜音之後就地拿掉
//   那位（或那個話題）的內容（下面的 `circleVisible…`）；server 下次讀取本來就會拿掉。
// - 不樂觀：靜音前畫面先確認一次（Bruce 選定），server 回 ok 才改；失敗照舊、給提示。
// - 靜音成功之後（要靜音卻不知道成功了沒有也一樣），「她們的動態」首頁的手機快照在背景清掉（PR-10b 之二，Bruce
//   2026-12-19 選定）：重開 App 不畫靜音之前存的那一份。送出之前、拿到結果之後都不等它（#233 主審第 2 輪）。逾時
//   之後擋住快照的寫入，到那一次的結果真的回來為止（#239 主審第 1 輪開開關之前第 1 項）。
// - 同一個對象一次只送一個；送的期間再按不送（畫面把按鈕停用）。
// - 取消靜音之後，server 先前拿掉的內容要等下次讀取才回來（App 手上沒有）。
// - 綁帳號：換帳號或登出就整份清空；路上的請求回來時先確認登入者沒換，才寫入與提示（同按讚，
//   PR-8a 預審 P2 的先例）。
// - 回報不改畫面：送出、回提示。
// - 「已靜音」頁讀 server 的清單（PR-7f），在那裡一個個取消（[practiceCircleMuteListProvider]）。
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../domain/entities/practice_circle_activity.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../repositories/practice_circle_feed_snapshot_store.dart';
import 'practice_chat_providers.dart';
import 'practice_circle_activity_unread_provider.dart';
import 'practice_circle_providers.dart';

/// 一次回報或靜音的請求最多等多久；過了當成失敗（server 可能已經寫了，下次讀取會對回來）。
const Duration kCircleModerationRequestTimeout = Duration(seconds: 10);

/// 測試可以換短一點的逾時。
final circleModerationRequestTimeoutProvider =
    Provider<Duration>((ref) => kCircleModerationRequestTimeout);

/// 回報之後給使用者看的提示。
enum CircleReportFeedback {
  reported('已收到回報，謝謝你'),
  capped('今天回報太多次了，明天再試'),
  notFound('已經看不到了'),
  rateLimited('太快了，稍等一下'),
  unavailable('生活圈暫時休息中'),
  failed('沒有送出，再試一次');

  const CircleReportFeedback(this.message);

  final String message;
}

/// 靜音或取消靜音之後給使用者看的提示。
enum CircleMuteFeedback {
  muted('已靜音'),
  unmuted('已取消靜音'),
  capped('靜音的帳號太多了，先取消幾個再試'),
  notFound('這個帳號已經看不到了'),
  rateLimited('太快了，稍等一下'),
  unavailable('生活圈暫時休息中'),
  failed('沒有改成功，再試一次');

  const CircleMuteFeedback(this.message);

  final String message;

  /// 照要的做到了。
  bool get succeeded =>
      this == CircleMuteFeedback.muted || this == CircleMuteFeedback.unmuted;
}

/// 這次在 App 裡改成功的靜音，與正在送的對象。
class CircleModerationState {
  const CircleModerationState({
    this.owner,
    this.overrides = const <CircleMuteTarget, bool>{},
    this.pending = const <CircleMuteTarget>{},
  });

  /// 這份是哪個帳號的；null＝未登入。
  final String? owner;

  /// server 確認過的這次的改動：true 靜音、false 取消靜音。沒有的照 server 給的。
  final Map<CircleMuteTarget, bool> overrides;

  /// 正在送的對象。
  final Set<CircleMuteTarget> pending;

  /// 這個帳號現在算不算被靜音：這次改過的照改過的；沒改過的照 [server]（個人頁的 `muted`；
  /// 其他地方 server 已經拿掉被靜音的內容，給 false）。
  bool authorMuted(String authorId, {bool server = false}) =>
      overrides[CircleMuteTarget.author(authorId)] ?? server;

  /// 這個話題這次被靜音了沒。
  bool topicMuted(String? topic) =>
      topic != null && (overrides[CircleMuteTarget.topic(topic)] ?? false);

  bool isPending(CircleMuteTarget target) => pending.contains(target);

  /// 這次有靜音什麼（沒有的話畫面不用過濾）。
  bool get hidesAnything => overrides.containsValue(true);
}

class PracticeCircleModerationNotifier
    extends Notifier<CircleModerationState> {
  /// 每次 build（換帳號、登出）就加一：路上的請求回來時世代對不上就丟掉。
  int _generation = 0;

  @override
  CircleModerationState build() {
    final owner = ref.watch(
      practiceCollectionOwnerProvider.select((owner) => owner.valueOrNull),
    );
    _generation++;
    return CircleModerationState(owner: practiceOwnerId(owner));
  }

  /// 靜音或取消靜音（靜音的話畫面已經確認過）。回傳要給使用者看的提示；沒有登入、同一個對象
  /// 已經在送，或等的期間換了帳號時回 null。
  ///
  /// [owner] 是畫面上這份資料是哪個帳號讀的（「已靜音」頁是那份清單的）：現在登入的不是他（選單、確認窗開著
  /// 或按下去之後換了帳號）就不送，回 null（#243，同按讚）。
  Future<CircleMuteFeedback?> setMuted(
    CircleMuteTarget target, {
    required bool muted,
    required String? owner,
  }) async {
    // 讀 state 會先做完還沒做的重建（換了帳號就是新帳號的，同按讚）。
    if (owner == null ||
        state.owner != owner ||
        state.pending.contains(target)) {
      return null;
    }
    final generation = _generation;
    // ref 一律在 await 之前讀（同按讚）。
    final api = ref.read(practiceChatApiServiceProvider);
    final timeout = ref.read(circleModerationRequestTimeoutProvider);
    final snapshots = ref.read(practiceCircleFeedSnapshotStoreProvider);
    state = CircleModerationState(
      owner: owner,
      overrides: state.overrides,
      pending: {...state.pending, target},
    );
    final request = api.setPracticeCircleMute(target: target, muted: muted);
    CircleMuteResult result;
    var timedOut = false;
    try {
      result = await request.timeout(timeout);
    } on TimeoutException {
      result = const CircleMuteResult(CircleMuteStatus.failed);
      timedOut = true;
    }
    // 先讀 state 把重建做完再比（同按讚）。
    final sameOwner = state.owner == owner;
    // 首頁的手機快照是靜音之前存的，可能有這一位或這個話題（PR-10b 之二，Bruce 2026-12-19 選定）：要清就在背景清掉、
    // 手機上有那一份時記下次開 App 先清，不等它（[_clearsSnapshot]）。還是同一個帳號就清，等的期間登出又登入也清；
    // 換了帳號不清（換帳號時練習室資料關卡清過）。
    if (sameOwner && _clearsSnapshot(result, muted: muted)) {
      snapshots.clearAfterMute();
    }
    // 要靜音卻逾時：server 可能還在做，首頁快照先不存，等這一次真的回來（[_holdSnapshotsUntilSettled]）。
    if (muted && timedOut) {
      _holdSnapshotsUntilSettled(request, owner, snapshots);
    }
    // 等的期間換了帳號：這個結果不屬於現在的帳號。
    if (!sameOwner) return null;
    // 等的期間登出又登入同一個帳號：這一層已經重來（[build]），結果不放進來。新登入記在記憶體裡的第一頁可能是靜音
    // 之前讀的，這一層又不會拿掉她，再進來就先畫出她（#242 主審第 1 輪開開關之前第 4 項，Bruce 2026-12-21 選定
    // 「登出又登入過才清記憶體」）：結果跟手機快照一樣要清（[_clearsSnapshot]：成功，或不知道成功了沒有），就把現在
    // 這次登入的記憶體整份清掉，再進來等新的一頁。記憶體在這裡才讀：送出前讀到的是上一次登入的那一份，登入時就換掉了
    // （這個 notifier 不會被丟掉，等完再讀 ref 也可以，同上面讀 state）。同一次登入裡靜音照舊，這一層馬上拿掉她，
    // 記憶體不清。
    if (generation != _generation) {
      if (_clearsSnapshot(result, muted: muted)) {
        ref.read(practiceCircleFeedMemoryProvider).clear();
      }
      return null;
    }
    final pending = {...state.pending}..remove(target);
    if (result.status == CircleMuteStatus.ok) {
      state = CircleModerationState(
        owner: owner,
        overrides: {...state.overrides, target: result.muted},
        pending: pending,
      );
      // server 說的跟要的不一樣（不該發生）：照 server 記，提示沒改成功。
      if (result.muted != muted) return CircleMuteFeedback.failed;
      return muted ? CircleMuteFeedback.muted : CircleMuteFeedback.unmuted;
    }
    state = CircleModerationState(
      owner: owner,
      overrides: state.overrides,
      pending: pending,
    );
    return switch (result.status) {
      CircleMuteStatus.capped => CircleMuteFeedback.capped,
      CircleMuteStatus.notFound => CircleMuteFeedback.notFound,
      CircleMuteStatus.rateLimited => CircleMuteFeedback.rateLimited,
      CircleMuteStatus.unavailable => CircleMuteFeedback.unavailable,
      _ => CircleMuteFeedback.failed,
    };
  }

  /// 這個結果要不要清首頁的手機快照：要靜音，server 說現在是靜音的，或不知道成功了沒有（逾時、連不上、回應看不懂、
  /// server 出錯；server 可能已經記了）就清。不清：取消靜音，server 說還是靜音的也一樣（使用者要看得到她；快照裡少的，
  /// 新的一頁會補回來）；server 明確拒絕（滿了、找不到、太頻繁、沒開、其他 4xx，都還沒寫入）；server 說沒改成。前兩種
  /// 不清的分法是 #239 主審第 1 輪開開關之前第 2 項。
  static bool _clearsSnapshot(CircleMuteResult result, {required bool muted}) {
    if (!muted) return false;
    return switch (result.status) {
      CircleMuteStatus.ok => result.muted,
      CircleMuteStatus.failed => true,
      _ => false,
    };
  }

  /// 靜音逾時之後 server 可能還在做（#239 主審第 1 輪開開關之前第 1 項，Bruce 2026-12-20 選定「等那次的結果回來」）：
  /// 這時重讀的首頁可能還有那一位或那個話題，世代擋不住（是逾時之後才送出的），存起來重開 App 就先畫出她。所以擋住
  /// 首頁快照的寫入（[PracticeCircleFeedSnapshotStore.hold]），到這一次請求真的回來為止；回來時還是送出時那個帳號
  /// （中間登出又登入也算），結果是成功或還是不知道成功了沒有，就再清一次，然後放開。逾時的時候換了帳號也擋：之後換
  /// 回來，讀到的首頁一樣可能還有她。一直沒回來，這次開 App 都不存（只少了快照）。畫面照樣先回「沒有改成功」，不改
  /// 這次的靜音狀態。
  void _holdSnapshotsUntilSettled(
    Future<CircleMuteResult> request,
    String owner,
    PracticeCircleFeedSnapshotStore snapshots,
  ) {
    final release = snapshots.hold();
    unawaited(() async {
      try {
        final late = await request;
        if (state.owner == owner && _clearsSnapshot(late, muted: true)) {
          snapshots.clearAfterMute();
        }
      } catch (_) {
        // setPracticeCircleMute 不丟錯；讀 state 時這份已經丟掉（App 結束）就不清。
      } finally {
        release();
      }
    }());
  }

  /// 回報一個對象。回傳要給使用者看的提示；沒有登入或等的期間換了帳號時回 null。[owner] 同
  /// [setMuted]：現在登入的不是畫面上那份資料的帳號就不送（#243）。
  Future<CircleReportFeedback?> report({
    required String targetKey,
    required CircleReportReason reason,
    required String? owner,
  }) async {
    if (owner == null || state.owner != owner) return null;
    final generation = _generation;
    final api = ref.read(practiceChatApiServiceProvider);
    final timeout = ref.read(circleModerationRequestTimeoutProvider);
    CircleReportStatus status;
    try {
      status = await api
          .reportPracticeCircleTarget(targetKey: targetKey, reason: reason)
          .timeout(timeout);
    } on TimeoutException {
      status = CircleReportStatus.failed;
    }
    if (state.owner != owner || generation != _generation) return null;
    return switch (status) {
      CircleReportStatus.reported => CircleReportFeedback.reported,
      CircleReportStatus.capped => CircleReportFeedback.capped,
      CircleReportStatus.notFound => CircleReportFeedback.notFound,
      CircleReportStatus.rateLimited => CircleReportFeedback.rateLimited,
      CircleReportStatus.unavailable => CircleReportFeedback.unavailable,
      CircleReportStatus.failed => CircleReportFeedback.failed,
    };
  }
}

/// 動態、串詳情、個人頁、活動頁共用的一份（不是 autoDispose：離開子頁再回來照樣拿掉）。
final practiceCircleModerationProvider =
    NotifierProvider<PracticeCircleModerationNotifier, CircleModerationState>(
  PracticeCircleModerationNotifier.new,
);

/// 畫面要疊的那一份：只有 [owner] 的才算（換帳號重建之前不借前一個帳號的）；server 沒開回報與
/// 靜音（[reports] 是 false）時也不疊。旗標中途關掉之後 server 不再篩動態、串與個人頁的靜音，
/// 這次在 App 裡靜音的也不再拿掉：那時沒有「⋯」、也沒有「已靜音」頁可以取消（PR-8d 預審 P3）。
/// 活動頁與鈴鐺除外，server 不看旗標、照樣排掉靜音的帳號（規格 8.5 末的 PR-7e 定案）。
CircleModerationState circleModerationFor(
  CircleModerationState moderation, {
  required String? owner,
  required bool reports,
}) =>
    reports && moderation.owner == owner
        ? moderation
        : CircleModerationState(owner: owner);

// ── 靜音之後就地拿掉（server 下次讀取本來就會拿掉，8.5 末的 PR-7d 定案「靜音怎麼套用」）──────

/// 一串留言：拿掉被靜音帳號的留言，連同接在底下的（回覆對象不在就接不上，同
/// [parseCircleComments]；server 給的順序是先有回覆對象才有回覆）。
List<CircleComment> circleVisibleComments(
  List<CircleComment> comments,
  CircleModerationState moderation,
) {
  if (!moderation.hidesAnything) return comments;
  final dropped = <int>{};
  final kept = <CircleComment>[];
  for (final comment in comments) {
    final parent = comment.parentN;
    if (moderation.authorMuted(comment.author.id) ||
        (parent != null && dropped.contains(parent))) {
      dropped.add(comment.n);
      continue;
    }
    kept.add(comment);
  }
  return dropped.isEmpty ? comments : List.unmodifiable(kept);
}

/// 預覽拿掉被靜音帳號的留言；沒變就回原本那一則。
CirclePost _withVisiblePreview(
  CirclePost post,
  CircleModerationState moderation,
) {
  final preview = circleVisibleComments(post.preview, moderation);
  return identical(preview, post.preview) ? post : post.withPreview(preview);
}

/// 動態的貼文：拿掉被靜音帳號的貼文與被靜音話題的貼文（她的貼文沒有話題，只看作者）；留下的
/// 貼文，預覽拿掉被靜音帳號的留言。
List<CirclePost> circleVisibleFeedPosts(
  List<CirclePost> posts,
  CircleModerationState moderation,
) {
  if (!moderation.hidesAnything) return posts;
  return List.unmodifiable(
    posts
        .where((post) =>
            !moderation.authorMuted(post.author.id) &&
            !moderation.topicMuted(post.topicCode))
        .map((post) => _withVisiblePreview(post, moderation)),
  );
}

/// 個人頁的貼文分頁：貼文照常列（話題靜音只管動態；被靜音帳號的貼文 server 也照列，只是不收
/// 留言），預覽拿掉被靜音帳號的留言。
List<CirclePost> circleVisibleProfilePosts(
  List<CirclePost> posts,
  CircleModerationState moderation,
) {
  if (!moderation.hidesAnything) return posts;
  return List.unmodifiable(
    posts.map((post) => _withVisiblePreview(post, moderation)),
  );
}

/// 個人頁的回覆分頁：拿掉被靜音帳號的留言，也拿掉在被靜音帳號的貼文底下的（每一筆都帶著那則
/// 貼文的作者與內文，PR-7d 預審第 2 輪 P3）。
///
/// 已知限制（預審 P3）：回在被靜音帳號的留言底下的那幾筆照列。server 下次讀取會拿掉它們，但
/// App 手上的這一筆沒有它回的那一則留言的作者，判斷不了。
List<CircleProfileReply> circleVisibleProfileReplies(
  List<CircleProfileReply> replies,
  CircleModerationState moderation,
) {
  if (!moderation.hidesAnything) return replies;
  return List.unmodifiable(replies.where((reply) =>
      !moderation.authorMuted(reply.comment.author.id) &&
      !moderation.authorMuted(reply.postAuthor.id)));
}

/// 你的分支：拿掉被靜音帳號給你的回覆（接在底下的你的回覆，留言樹本來就接不上），被靜音帳號
/// 按的讚也拿掉。
List<CircleBranchNode> circleVisibleBranch(
  List<CircleBranchNode> branch,
  CircleModerationState moderation,
) {
  if (!moderation.hidesAnything) return branch;
  final kept = <CircleBranchNode>[];
  for (final node in branch) {
    final author = node.author;
    if (author != null && moderation.authorMuted(author.id)) continue;
    final likedBy = node.likedBy;
    kept.add(likedBy != null && moderation.authorMuted(likedBy.id)
        ? node.withoutLikedBy()
        : node);
  }
  return List.unmodifiable(kept);
}

/// 活動頁：拿掉被靜音帳號的那幾筆（server 在 M2 就排掉它們，PR-7e）。
List<CircleActivityItem> circleVisibleActivity(
  List<CircleActivityItem> items,
  CircleModerationState moderation,
) {
  if (!moderation.hidesAnything) return items;
  return List.unmodifiable(
    items.where((item) => !moderation.authorMuted(item.author.id)),
  );
}

/// 熱門話題：不列被靜音的話題（同 server）。
List<CircleTrendingTopic> circleVisibleTrending(
  List<CircleTrendingTopic> topics,
  CircleModerationState moderation,
) {
  if (!moderation.hidesAnything) return topics;
  return List.unmodifiable(
    topics.where((topic) => !moderation.topicMuted(topic.topic)),
  );
}

// ── 「已靜音」頁（PR-7f）─────────────────────────────────────────────────────

/// 「已靜音」頁目前的清單。
class CircleMuteListState {
  const CircleMuteListState({
    this.owner,
    this.list = const CircleMuteList(),
    this.unavailable = false,
  });

  /// server 沒有回報與靜音（旗標關著、舊 server，或中途關掉）：畫面顯示「休息中」。
  const CircleMuteListState.unavailable({String? owner})
      : this(owner: owner, unavailable: true);

  /// 這份清單是哪個帳號載的；null＝未登入。畫面只顯示跟目前登入者一樣的。
  final String? owner;
  final CircleMuteList list;
  final bool unavailable;
}

class PracticeCircleMuteListNotifier
    extends AutoDisposeAsyncNotifier<CircleMuteListState> {
  /// 每次重新載入就加一：比它舊的載入回來時直接丟掉（同活動頁）。
  int _generation = 0;
  final PracticeBuildTracker _builds = PracticeBuildTracker();

  /// 號碼：每次開始讀清單、每次取消成功都拿一個（照先後往上加）。
  int _seq = 0;

  /// 這一份（目前帳號）取消成功的對象，與取消成功時拿的號碼。比它早開始的讀取回來時照樣不列：
  /// server 可能在取消之前就讀好了（預審 P3）。
  final Map<CircleMuteTarget, int> _unmutedAt = {};

  @override
  Future<CircleMuteListState> build() {
    _generation++;
    _unmutedAt.clear();
    // 回報與靜音開著沒有變了就重建（只看這一項）。在 await 之前 watch。
    ref.watch(practiceCircleActivityUnreadProvider.select((s) => s.reports));
    return _builds.track(_load(read: false));
  }

  /// 下拉重整／錯誤重試。第一次載入還沒回來時等它就好（同活動頁，#141 主審 P2）。
  Future<void> refresh() async {
    final previous = state;
    if (_builds.pending) return practiceAwaitPendingBuild(future);
    final generation = ++_generation;
    state = const AsyncLoading<CircleMuteListState>().copyWithPrevious(previous);
    final next = await AsyncValue.guard(() => _load(read: true));
    if (generation != _generation) return;
    state = next;
  }

  /// 取消靜音一筆，成功就從清單拿掉（不重新讀）。回傳要給使用者看的提示；null＝不用提示
  /// （正在送、換了帳號）。[owner] 是畫面上那份清單是哪個帳號的：這份清單不是他的（換帳號之後重新載入的
  /// 期間，Riverpod 留著上一份；或已經換成新帳號的、畫面還沒重畫），或現在登入的不是他，就不送（#243）。
  Future<CircleMuteFeedback?> unmute(
    CircleMuteTarget target, {
    required String? owner,
  }) async {
    final current = state.valueOrNull;
    if (owner == null ||
        current == null ||
        current.owner != owner ||
        current.unavailable) {
      return null;
    }
    final moderation = ref.read(practiceCircleModerationProvider.notifier);
    final feedback =
        await moderation.setMuted(target, muted: false, owner: owner);
    if (feedback != CircleMuteFeedback.unmuted) return feedback;
    // 等的期間重新載入過：照最新的那份拿掉。換了帳號就不動（那份是新帳號的）。
    final latest = state.valueOrNull;
    if (latest == null || latest.owner != current.owner) return feedback;
    _unmutedAt[target] = ++_seq;
    state = AsyncData(CircleMuteListState(
      owner: latest.owner,
      list: target.isTopic
          ? latest.list.withoutTopic(target.value)
          : latest.list.withoutAuthor(target.value),
      unavailable: latest.unavailable,
    ));
    return feedback;
  }

  Future<CircleMuteListState> _load({required bool read}) async {
    final rawOwner = read
        ? await ref.read(practiceCollectionOwnerProvider.future)
        : await ref.watch(
            practiceCollectionOwnerProvider.selectAsync((id) => id),
          );
    final owner = practiceOwnerId(rawOwner);
    if (owner == null) return const CircleMuteListState();
    // ref 一律在等網路之前讀（同活動頁）。
    final features = ref.read(practiceCircleActivityUnreadProvider.notifier);
    final known = ref.read(practiceCircleActivityUnreadProvider);
    // 不知道（直接打開網址、這次登入還沒讀過動態）或關著：不送請求，畫面顯示休息中（同活動頁，
    // #162 主審 P1）。
    if (known.owner != owner || known.reports != true) {
      return CircleMuteListState.unavailable(owner: owner);
    }
    final api = ref.read(practiceChatApiServiceProvider);
    final ticket = features.beginRead();
    final startedAt = ++_seq;
    final list = await api
        .fetchPracticeCircleMutes()
        .timeout(kPracticeCircleFeedRequestTimeout);
    if (list == null) {
      // server 說回報與靜音沒開（例如中途關掉）：記下來，之後打開、重整都不再送，到動態的第一頁
      // 再讀到開著為止（同活動頁，#162 修正的預審 P3）。
      features.observe(
        owner: owner,
        unread: null,
        replies: null,
        reports: false,
        ticket: ticket,
      );
      return CircleMuteListState.unavailable(owner: owner);
    }
    var shown = list;
    for (final MapEntry(key: target, value: at) in _unmutedAt.entries) {
      if (at <= startedAt) continue;
      shown = target.isTopic
          ? shown.withoutTopic(target.value)
          : shown.withoutAuthor(target.value);
    }
    return CircleMuteListState(owner: owner, list: shown);
  }
}

/// **autoDispose**：離開「已靜音」頁就丟掉，下次打開重抓。
final practiceCircleMuteListProvider = AsyncNotifierProvider.autoDispose<
    PracticeCircleMuteListNotifier, CircleMuteListState>(
  PracticeCircleMuteListNotifier.new,
);
