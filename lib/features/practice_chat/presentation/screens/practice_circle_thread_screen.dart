// 生活圈的串詳情（規格 14.1）：`/practice-moments/thread?key=`。
//
// 最上面是貼文本身（不能再點，串預覽關掉），下面是整串已經到時間的留言：最多兩層縮排，
// 更深的攤平成「回覆 @名字」（[CircleCommentTree]）。點頭像或名字進個人頁。可以私訊已抽到的
// 她（不帶引用）。頁首的 AI 揭露固定不捲（17 第 10 項）。
//
// 留言（PR-8b）：server 開了留言（`features.replies`）才有底部的回覆框；這則不收留言
// （`canReply` 是 false：超過 7 天、作者被你靜音）時換成一行字。你的回覆與 AI 給你的回覆接在
// 串裡（只有你看得到）。第一次送出前先問生活圈留言自己的同意（規格 12.1，修訂三十）。
//
// 從活動頁點進來（PR-8c）：第一次載到時捲到那一則（`focus`），找不到就照樣從頭打開；那一串
// 看不到（404）是正常狀態，換成活動頁的字，不給重試（規格 8.5 末的 PR-7e 定案）。
//
// 回報與靜音（PR-8d）：server 開了才有，貼文、全域留言與 AI 給你的回覆各有「⋯」。這次靜音的
// 帳號，它的留言連同底下的、它給你的回覆就地拿掉；貼文的作者被靜音時貼文照樣顯示（同 server
// 用連結打開），回覆框換成不能留言的那一行。回覆框正在回的那一則被拿掉時不再回它，框裡的字
// 留著；「還沒有人留言」照拿掉之後留言樹畫得出來的算（預審 P2-1、P3-4）。
import 'package:clock/clock.dart';
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/ai_data_sharing_consent.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_activity_unread_provider.dart';
import '../../data/providers/practice_circle_moderation_provider.dart';
import '../../data/providers/practice_circle_providers.dart';
import '../../data/providers/practice_circle_replies_provider.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../circle_auto_refresh.dart';
import '../circle_navigation.dart';
import '../widgets/circle_comment_tree.dart';
import '../widgets/circle_moderation_menu.dart';
import '../widgets/circle_post_tile.dart';
import '../widgets/circle_reply_composer.dart';
import '../widgets/circle_subpage_scaffold.dart';
import '../widgets/practice_moment_tile.dart';
import '../widgets/practice_moments_message.dart';

/// 可以顯示的內容：只有目前登入者載的才算（同 feed 的 `circleFeedStateFor`）。換帳號
/// 重抓中、或重抓失敗時，Riverpod 會留著前一個帳號的值；那些一律不顯示。
CircleThreadView? circleThreadViewFor(
  AsyncValue<CircleThreadView> thread,
  String? owner,
) {
  final view = thread.valueOrNull;
  return view != null && view.owner == owner ? view : null;
}

class PracticeCircleThreadScreen extends StatelessWidget {
  const PracticeCircleThreadScreen({
    super.key,
    required this.postKey,
    this.focusKey,
    this.fromActivity = false,
  });

  /// 路由帶進來的貼文鍵（已經 decode）；空的或格式不對（[isCirclePostKey]）＝網址壞了，
  /// 直接顯示看不到、不打 API。
  final String postKey;

  /// 從活動頁點進來時要捲到的那一則（AI 回你的那一則，或被按讚的你的那一則）。格式不對
  /// （[isCircleNodeKey]）就不捲，照樣打開。
  final String? focusKey;

  /// 從活動頁點進來：那一串看不到時說「這一串已經看不到了」（Bruce 2026-12-05 選定）。
  final bool fromActivity;

  static const loadingKey = ValueKey('circle-thread-loading');
  static const errorKey = ValueKey('circle-thread-error');
  static const retryKey = ValueKey('circle-thread-retry');
  static const notFoundKey = ValueKey('circle-thread-not-found');
  static const unavailableKey = ValueKey('circle-thread-unavailable');
  static const listKey = ValueKey('circle-thread-list');
  static const noCommentsKey = ValueKey('circle-thread-no-comments');

  static const notFoundTitle = '這則貼文已經看不到了';

  /// 從活動頁點進來、那一串看不到時的字（PR-8c）。活動頁列的回應沒有時間範圍，她的貼文過了
  /// 14 天、生活圈的貼文過了 30 天就點不開（規格 8.5 末的已知限制），不是只有 7 天。
  static const activityNotFoundTitle = '這一串已經看不到了';
  static const activityNotFoundMessage = '可能已經過了保存的天數，或被收起來了。';

  @override
  Widget build(BuildContext context) {
    final key = postKey.trim();
    final focus = focusKey?.trim();
    return CircleSubpageScaffold(
      title: '貼文',
      body: isCirclePostKey(key)
          ? _ThreadBody(
              postKey: key,
              focusKey: focus != null && isCircleNodeKey(focus) ? focus : null,
              fromActivity: fromActivity,
            )
          : _ThreadNotFound(fromActivity: fromActivity),
    );
  }
}

/// 回覆框現在回的是哪一則（null＝貼文本身）。
typedef _ReplyTarget = ({String parentKey, String name});

/// 串詳情畫在畫面上的留言（PR-8d）：這次在 App 裡靜音的拿掉之後的留言、你的分支與這次送出的，
/// 以及留言樹放得進去的每一則的鍵（[placed]：回覆對象被拿掉的接不上，不算）。
typedef _ShownThread = ({
  CircleModerationState moderation,
  List<CircleComment> comments,
  List<CircleBranchNode> branch,
  List<CircleOutgoingReply> outgoing,
  Set<String> placed,
});

/// 串詳情畫在畫面上的留言（[_ShownThread]）。[moderation] 與 [replies] 是共用狀態目前的值
/// （畫面用 watch 讀到的，送出時用 read 讀到的）：不是 [owner] 的不算，server 沒開回報與靜音時
/// 不疊這次的靜音（同 server，預審 P3）。
_ShownThread _shownThread(
  CircleThreadDetail detail,
  String? owner, {
  required CircleModerationState moderation,
  required CircleRepliesState replies,
}) {
  final shown = circleModerationFor(
    moderation,
    owner: owner,
    reports: detail.features.reports,
  );
  final comments = circleVisibleComments(detail.comments, shown);
  final branch = circleVisibleBranch(detail.myBranch, shown);
  final outgoing = replies.owner == owner
      ? replies.forPost(detail.post.key)
      : const <CircleOutgoingReply>[];
  final groups = circleCommentGroups(
    comments,
    postKey: detail.post.key,
    branch: branch,
    outgoing: outgoing,
  );
  return (
    moderation: shown,
    comments: comments,
    branch: branch,
    outgoing: outgoing,
    placed: circleCommentGroupKeys(groups),
  );
}

class _ThreadBody extends ConsumerStatefulWidget {
  const _ThreadBody({
    required this.postKey,
    this.focusKey,
    this.fromActivity = false,
  });

  final String postKey;

  /// 已經檢查過格式的要捲到的那一則（[PracticeCircleThreadScreen.focusKey]）。
  final String? focusKey;
  final bool fromActivity;

  @override
  ConsumerState<_ThreadBody> createState() => _ThreadBodyState();
}

class _ThreadBodyState extends ConsumerState<_ThreadBody> {
  final TextEditingController _draft = TextEditingController();
  final FocusNode _draftFocus = FocusNode();
  final ScrollController _scroll = ScrollController();
  final GlobalKey _revealAnchor = GlobalKey();
  _ReplyTarget? _target;

  /// 正在問同意（或準備送出）：送出鈕先不能按，不會連按兩次送兩則。
  bool _busy = false;

  /// 剛送出的那一則：送出後捲過去。從活動頁點進來時，一開始是要捲到的那一則。
  String? _revealKey;

  /// 從活動頁點進來、還沒捲過的那一則：第一次載到這一串時捲一次就清掉（PR-8c）。
  late String? _pendingFocus = widget.focusKey;

  /// 還在等第一波留言時的自動補查（載入優化規格第 5 節）：這次進來最多一次。
  late final CircleAutoRefresh<String> _autoRefresh = CircleAutoRefresh<String>(
    onCancel: (postKey) => ref
        .read(practiceCircleThreadProvider(postKey).notifier)
        .cancelAutoRefresh(),
  );

  /// App 進背景就取消還在等的補查。
  late final AppLifecycleListener _lifecycle;

  /// 這個畫面的路由：補查時間到了，被別的畫面蓋住（例如點進了個人頁）就不讀。
  ModalRoute<Object?>? _route;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onHide: _autoRefresh.cancel);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _route = ModalRoute.of(context);
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    _autoRefresh.dispose();
    _draft.dispose();
    _draftFocus.dispose();
    _scroll.dispose();
    super.dispose();
  }

  /// 下拉重整（正式開啟）：先取消還在等的補查。
  Future<void> _refresh(PracticeCircleThreadNotifier notifier) {
    _autoRefresh.cancel();
    return notifier.refresh();
  }

  /// 錯誤畫面的重試（B09）：先取消還在等的補查；送正式開啟還是純讀取由 notifier 決定。
  Future<void> _retry(PracticeCircleThreadNotifier notifier) {
    _autoRefresh.cancel();
    return notifier.retry();
  }

  /// 補查的時間到了：畫面在最上層、App 在前景，才交給 notifier 純讀；不然就當作取消。
  void _fireAutoRefresh(String? owner) {
    if (!mounted) return;
    final notifier =
        ref.read(practiceCircleThreadProvider(widget.postKey).notifier);
    if (!(_route?.isCurrent ?? true) || !circleAppInForeground()) {
      notifier.cancelAutoRefresh();
      return;
    }
    notifier.autoRefresh(owner: owner);
  }

  void _replyTo(CircleThreadEntry entry) {
    setState(() => _target = (parentKey: entry.key, name: entry.displayName));
    _draftFocus.requestFocus();
  }

  /// [key] 那一則現在還畫在這一串上（送出時用：讀共用狀態現在的值）。這一串讀不到了也算不在。
  bool _stillShown(String key, String? owner) {
    final view = circleThreadViewFor(
      ref.read(practiceCircleThreadProvider(widget.postKey)),
      owner,
    );
    final detail = view?.detail;
    if (detail == null) return false;
    return _shownThread(
      detail,
      owner,
      moderation: ref.read(practiceCircleModerationProvider),
      replies: ref.read(practiceCircleRepliesProvider),
    ).placed.contains(key);
  }

  /// 留言或 AI 給你的回覆的「⋯」（PR-8d）。[owner] 是這一串是哪個帳號讀的（#243）。
  void _openCommentMenu(CircleThreadEntry entry, String? owner) {
    final author = entry.author;
    if (author == null) return;
    showCircleModerationMenu(
      context,
      ref,
      CircleModerationSubject(
        author: author,
        kind: entry.kind == CircleEntryKind.ai
            ? CircleReportTargetKind.reply
            : CircleReportTargetKind.comment,
        owner: owner,
        targetKey: entry.key,
      ),
    );
  }

  Future<void> _send(CircleThreadDetail detail, String? owner) async {
    final text = circleReplyText(_draft.text);
    if (text == null || _busy || owner == null) return;
    final quota = ref.read(practiceCircleRepliesProvider).effectiveQuota;
    if (quota != null && quota.exhaustedAt(clock.now())) return;
    // 按下送出時回的是哪一則（問同意的期間可能被拿掉）。
    final target = _target;
    setState(() => _busy = true);
    var accepted = false;
    try {
      // 第一次留言前問生活圈留言自己的同意（規格 12.1）；四個值與開頭、處理那段都用留言的。
      accepted = await AiDataSharingConsent.ensure(
        context,
        featureLabel: '生活圈留言',
        consentKey: AiDataSharingConsent.circleReplyConsentKey,
        destinationLabel: AiDataSharingConsent.circleReplyDestinationLabel,
        dataDescription: AiDataSharingConsent.circleReplyDataDescription,
        purposeText: AiDataSharingConsent.circleReplyPurposeText,
        introText: AiDataSharingConsent.circleReplyIntroText,
        processingText: AiDataSharingConsent.circleReplyProcessingText,
      );
    } catch (_) {
      // 讀寫同意出錯（例如讀不到手機上的設定）：這次當成不同意，字留在框裡，送出鈕恢復，
      // 可以再按一次（預審 P3）。
      accepted = false;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
    if (!mounted) return;
    // 不同意只是不能留言：字留在框裡。問的期間換了帳號：這段字是前一個帳號寫的，不送。
    final currentOwner = practiceOwnerId(
      ref.read(practiceCollectionOwnerProvider).valueOrNull,
    );
    if (!accepted || currentOwner != owner) return;
    // 回的那一則在問同意的期間被拿掉了（它或它回的那一則的作者剛被你靜音）：不送，也不改成回
    // 貼文；框裡的字留著，回覆框不再顯示回誰（預審 P2-1）。
    if (target != null && !_stillShown(target.parentKey, owner)) {
      if (_target == target) setState(() => _target = null);
      return;
    }
    final postKey = detail.post.key;
    final replyId = ref.read(practiceCircleRepliesProvider.notifier).send(
          postKey: postKey,
          parentKey: target?.parentKey ?? postKey,
          body: text,
        );
    if (replyId == null) return;
    _draft.clear();
    _draftFocus.unfocus();
    setState(() {
      _target = null;
      _revealKey = 'u:$replyId';
    });
    _revealSoon(topLevel: target == null);
  }

  /// 送出後捲到那一則：在畫面上（或快到了）就捲過去；回貼文的排在最上面，還沒畫出來時先捲到
  /// 頂端。
  void _revealSoon({required bool topLevel}) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final anchor = _revealAnchor.currentContext;
      if (anchor != null) {
        Scrollable.ensureVisible(
          anchor,
          duration: AppMotion.scroll,
          curve: AppMotion.easeOut,
          alignment: 0.3,
        );
      } else if (topLevel && _scroll.hasClients) {
        _scroll.animateTo(
          0,
          duration: AppMotion.scroll,
          curve: AppMotion.easeOut,
        );
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    // 只在登入者換人時變（token 更新會再送同一個 id）。
    final owner = practiceOwnerId(ref.watch(
      practiceCollectionOwnerProvider.select((value) => value.valueOrNull),
    ));
    // 換帳號：框裡的字與回的對象是前一個帳號的，清掉。
    ref.listen(
      practiceCollectionOwnerProvider.select((value) => value.valueOrNull),
      (previous, next) {
        if (practiceOwnerId(previous) == practiceOwnerId(next)) return;
        _draft.clear();
        if (mounted) {
          setState(() {
            _target = null;
            _revealKey = null;
          });
        }
      },
    );
    // 沒送出時念出原因：螢幕閱讀器的焦點不在那一則上，不念就不知道（預審 P3）。系統不支援
    // 念出時（例如較新的 Android）不念，那一則本身照樣念得到原因。
    ref.listen(practiceCircleRepliesProvider, (previous, next) {
      if (previous == null || !MediaQuery.supportsAnnounceOf(context)) return;
      for (final reply in next.forPost(widget.postKey)) {
        if (reply.status != CircleOutgoingStatus.failed) continue;
        final before = previous.replies[reply.replyId];
        if (before == null || before.status != CircleOutgoingStatus.sending) {
          continue;
        }
        SemanticsService.sendAnnouncement(
          View.of(context),
          circleReplyFailureText(reply.failure),
          Directionality.of(context),
        );
      }
    });
    final thread = ref.watch(practiceCircleThreadProvider(widget.postKey));
    final notifier =
        ref.read(practiceCircleThreadProvider(widget.postKey).notifier);
    final visible = circleThreadViewFor(thread, owner);
    final detail = thread.hasError && !thread.isLoading ? null : visible?.detail;
    // 還在等第一波留言的自動補查（第 5 節）：收到 server 的等待就排一次，時間到了再看條件。
    final refreshAfterMs = visible?.refreshAfterMs;
    if (refreshAfterMs != null && !thread.isLoading && !thread.hasError) {
      _autoRefresh.schedule(
        widget.postKey,
        refreshAfterMs,
        (_) => _fireAutoRefresh(owner),
      );
    }
    // 從活動頁點進來：第一次載到這一串時捲到那一則（只捲一次，之後的重整不再捲）。這一屏的
    // 留言樹接著就用它包錨點；那一則不在串裡（例如它回的留言的作者被你靜音了）就找不到錨點，
    // 照樣從頭打開（規格 8.5 末的 PR-7e 定案）。
    final focus = _pendingFocus;
    if (focus != null && detail != null) {
      _pendingFocus = null;
      _revealKey = focus;
      _revealSoon(topLevel: false);
    }
    // 這一串畫在畫面上的留言（這次靜音的拿掉之後，PR-8d）。
    final shown = detail == null
        ? null
        : _shownThread(
            detail,
            owner,
            moderation: ref.watch(practiceCircleModerationProvider),
            replies: ref.watch(practiceCircleRepliesProvider),
          );
    // 回覆框正在回的那一則不在畫面上了（它或它回的那一則的作者剛被你靜音，或重整後不在了）：
    // 不再回它，框裡的字留著（預審 P2-1）。同 [_pendingFocus]，在這一屏裡直接改，回覆框接著用
    // 改過的。
    final target = _target;
    if (target != null &&
        shown != null &&
        !shown.placed.contains(target.parentKey)) {
      _target = null;
    }

    final list = RefreshIndicator(
      key: const ValueKey('circle-thread-refresh'),
      color: AppColors.ctaStart,
      backgroundColor: AppColors.brandSurface,
      onRefresh: () => _refresh(notifier),
      child: _content(context, thread, visible, notifier, shown),
    );
    final composer =
        detail == null || shown == null ? null : _composer(detail, owner, shown);
    if (composer == null) return list;
    return Column(
      children: [
        Expanded(child: list),
        composer,
      ],
    );
  }

  /// 底部：server 開了留言才有。這則不收留言（或作者這次被你靜音了，同 server 的 `canReply`）
  /// 時換成一行字。
  Widget? _composer(
    CircleThreadDetail detail,
    String? owner,
    _ShownThread shown,
  ) {
    if (!detail.features.replies) return null;
    if (!detail.post.canReply ||
        shown.moderation.authorMuted(detail.post.author.id)) {
      return const CircleReplyClosedBar();
    }
    final replies = ref.watch(practiceCircleRepliesProvider);
    return CircleReplyComposer(
      controller: _draft,
      focusNode: _draftFocus,
      targetName: _target?.name,
      onClearTarget: () => setState(() => _target = null),
      quota: replies.owner == owner ? replies.effectiveQuota : null,
      now: clock.now(),
      busy: _busy,
      onSend: () => _send(detail, owner),
    );
  }

  Widget _content(
    BuildContext context,
    AsyncValue<CircleThreadView> thread,
    CircleThreadView? visible,
    PracticeCircleThreadNotifier notifier,
    _ShownThread? shown,
  ) {
    // 錯誤優先於「有舊資料」：連不上就要講（同 feed）。
    if (thread.hasError && !thread.isLoading) {
      return PracticeMomentsMessage(
        stateKey: PracticeCircleThreadScreen.errorKey,
        retryKey: PracticeCircleThreadScreen.retryKey,
        icon: Icons.wifi_off_rounded,
        title: '連不上，這則貼文先顯示不出來',
        message: '下拉重整，或按下面的按鈕再試一次。',
        onRetry: () => _retry(notifier),
      );
    }
    if (visible == null) {
      return const PracticeMomentsMessage(
        stateKey: PracticeCircleThreadScreen.loadingKey,
        icon: Icons.hourglass_empty_rounded,
        title: '正在讀這則貼文…',
        message: '留言會跟著一起出來。',
      );
    }
    if (visible.unavailable) {
      return const CircleUnavailableMessage(
        stateKey: PracticeCircleThreadScreen.unavailableKey,
      );
    }
    final detail = visible.detail;
    if (visible.notFound || detail == null || shown == null) {
      return _ThreadNotFound(fromActivity: widget.fromActivity);
    }

    final post = detail.post;
    // 這次在 App 裡靜音的（PR-8d）：被靜音帳號的留言連同底下的、它給你的回覆就地拿掉（[shown]）；
    // 作者被靜音的貼文照樣顯示（同 server 用連結打開），只是不收留言。
    final authorMuted = shown.moderation.authorMuted(post.author.id);
    // 按讚（PR-8a）：server 開了按讚、這則也收按讚，貼文與留言才可以按。
    final likeable = detail.features.likes && post.canLike;
    // 留言（PR-8b）：server 開了留言、這則也收留言，才有「回覆」。
    final replyable = detail.features.replies && post.canReply && !authorMuted;
    // 回報與靜音（PR-8d）：server 開了才有「⋯」。
    final reports = detail.features.reports;
    final dmProfileIds = ref.watch(practiceCircleDmProfileIdsProvider);
    // 私訊引用（PR-9c）：✈︎ 帶不帶那則看共用的那一份（同動態與個人頁）。這一串的讀取也記進去了，
    // 之後別的讀取說關了就是關了（#173 主審第 1 輪 P2）。
    final dmQuote = ref.watch(
      practiceCircleActivityUnreadProvider.select(
        (activity) =>
            activity.owner == visible.owner && activity.dmQuote == true,
      ),
    );
    final replies = ref.read(practiceCircleRepliesProvider.notifier);
    // 留言樹畫得出來的才算（回覆對象被拿掉、接不上的不算），不然留言區空著卻沒有「還沒有人
    // 留言」（預審 P3-4）。
    final hasAny = shown.placed.isNotEmpty;
    // 相對時間的基準取一次，整屏一致。
    final now = clock.now();
    // 這一串是哪個帳號讀的（[circleThreadViewFor] 只給目前帳號的）：按讚、私訊、「⋯」帶著它，換了帳號就不做
    // （#243）。
    final owner = visible.owner;
    return ListView(
      key: PracticeCircleThreadScreen.listKey,
      controller: _scroll,
      // 下拉重整需要永遠可捲動，否則內容不滿一屏時拉不動。
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        CirclePostTile(
          post: post,
          now: now,
          owner: owner,
          showPreview: false,
          likeable: likeable,
          onAuthorTap: () => openCircleProfile(context, post.author.id),
          onDm: circlePostShowsDm(post, dmProfileIds)
              ? () => openCircleDm(
                    context,
                    ref,
                    post.author.id,
                    owner: owner,
                    post: post,
                    dmQuote: dmQuote,
                  )
              : null,
          onMore: reports
              ? () => showCircleModerationMenu(
                    context,
                    ref,
                    CircleModerationSubject(
                      author: post.author,
                      kind: CircleReportTargetKind.post,
                      owner: owner,
                      targetKey: post.key,
                      topicCode: post.topicCode,
                      topicLabel: post.topicTag,
                    ),
                  )
              : null,
        ),
        const PracticeMomentDivider(),
        if (!hasAny)
          _NoComments(pending: post.threadStatus == CircleThreadStatus.pending)
        else
          CircleCommentTree(
            comments: shown.comments,
            now: now,
            owner: owner,
            likeable: likeable,
            postKey: post.key,
            branch: shown.branch,
            outgoing: shown.outgoing,
            actions: CircleCommentActions(
              onReply: replyable ? _replyTo : null,
              onRetry: replies.retry,
              onDiscard: replies.discard,
              onMore:
                  reports ? (entry) => _openCommentMenu(entry, owner) : null,
            ),
            revealEntryKey: _revealKey,
            revealAnchor: _revealAnchor,
            onAuthorTap: (author) => openCircleProfile(context, author.id),
          ),
      ],
    );
  }
}

class _NoComments extends StatelessWidget {
  const _NoComments({required this.pending});

  /// 串還在長（留言會隨時間出現）。
  final bool pending;

  @override
  Widget build(BuildContext context) {
    return Padding(
      key: PracticeCircleThreadScreen.noCommentsKey,
      padding: const EdgeInsets.fromLTRB(16, 24, 16, 0),
      child: Text(
        pending ? '留言還在路上，晚點再來看看。' : '還沒有人留言。',
        textAlign: TextAlign.center,
        style: AppTypography.bodySmall.copyWith(
          color: AppColors.onBackgroundSecondary.withValues(alpha: 0.78),
        ),
      ),
    );
  }
}

class _ThreadNotFound extends StatelessWidget {
  const _ThreadNotFound({required this.fromActivity});

  /// 從活動頁點進來：換成活動頁的字（那一串可能早就過了 7 天）。
  final bool fromActivity;

  @override
  Widget build(BuildContext context) {
    return PracticeMomentsMessage(
      stateKey: PracticeCircleThreadScreen.notFoundKey,
      icon: Icons.visibility_off_outlined,
      title: fromActivity
          ? PracticeCircleThreadScreen.activityNotFoundTitle
          : PracticeCircleThreadScreen.notFoundTitle,
      message: fromActivity
          ? PracticeCircleThreadScreen.activityNotFoundMessage
          : '可能已經超過 7 天，或被收起來了。',
    );
  }
}
