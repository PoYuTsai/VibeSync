// 生活圈的串詳情（規格 14.1）：`/practice-moments/thread?key=`。
//
// 最上面是貼文本身（不能再點，串預覽關掉），下面是整串已經到時間的留言：最多兩層縮排，
// 更深的攤平成「回覆 @名字」（[CircleCommentTree]）。點頭像或名字進個人頁。可以私訊已抽到的
// 她（不帶引用）。頁首的 AI 揭露固定不捲（17 第 10 項）。
//
// 留言（PR-8b）：server 開了留言（`features.replies`）才有底部的回覆框；這則不收留言
// （`canReply` 是 false：超過 7 天、作者被你靜音）時換成一行字。你的回覆與 AI 給你的回覆接在
// 串裡（只有你看得到）。第一次送出前先問生活圈留言自己的同意（規格 12.1，修訂三十）。
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_motion.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/ai_data_sharing_consent.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_providers.dart';
import '../../data/providers/practice_circle_replies_provider.dart';
import '../../domain/entities/practice_circle_feed.dart';
import '../circle_navigation.dart';
import '../widgets/circle_comment_tree.dart';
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
  const PracticeCircleThreadScreen({super.key, required this.postKey});

  /// 路由帶進來的貼文鍵（已經 decode）；空的或格式不對（[isCirclePostKey]）＝網址壞了，
  /// 直接顯示看不到、不打 API。
  final String postKey;

  static const loadingKey = ValueKey('circle-thread-loading');
  static const errorKey = ValueKey('circle-thread-error');
  static const retryKey = ValueKey('circle-thread-retry');
  static const notFoundKey = ValueKey('circle-thread-not-found');
  static const unavailableKey = ValueKey('circle-thread-unavailable');
  static const listKey = ValueKey('circle-thread-list');
  static const noCommentsKey = ValueKey('circle-thread-no-comments');

  static const notFoundTitle = '這則貼文已經看不到了';

  @override
  Widget build(BuildContext context) {
    final key = postKey.trim();
    return CircleSubpageScaffold(
      title: '貼文',
      body: isCirclePostKey(key)
          ? _ThreadBody(postKey: key)
          : const _ThreadNotFound(),
    );
  }
}

/// 回覆框現在回的是哪一則（null＝貼文本身）。
typedef _ReplyTarget = ({String parentKey, String name});

class _ThreadBody extends ConsumerStatefulWidget {
  const _ThreadBody({required this.postKey});

  final String postKey;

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

  /// 剛送出的那一則：送出後捲過去。
  String? _revealKey;

  @override
  void dispose() {
    _draft.dispose();
    _draftFocus.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _replyTo(CircleThreadEntry entry) {
    setState(() => _target = (parentKey: entry.key, name: entry.displayName));
    _draftFocus.requestFocus();
  }

  Future<void> _send(CircleThreadDetail detail, String? owner) async {
    final text = circleReplyText(_draft.text);
    if (text == null || _busy || owner == null) return;
    final quota = ref.read(practiceCircleRepliesProvider).effectiveQuota;
    if (quota != null && quota.exhaustedAt(DateTime.now())) return;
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
    final postKey = detail.post.key;
    final target = _target;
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

    final list = RefreshIndicator(
      key: const ValueKey('circle-thread-refresh'),
      color: AppColors.ctaStart,
      backgroundColor: AppColors.brandSurface,
      onRefresh: notifier.refresh,
      child: _content(context, thread, visible, notifier),
    );
    final composer = detail == null ? null : _composer(detail, owner);
    if (composer == null) return list;
    return Column(
      children: [
        Expanded(child: list),
        composer,
      ],
    );
  }

  /// 底部：server 開了留言才有。這則不收留言時換成一行字。
  Widget? _composer(CircleThreadDetail detail, String? owner) {
    if (!detail.features.replies) return null;
    if (!detail.post.canReply) return const CircleReplyClosedBar();
    final replies = ref.watch(practiceCircleRepliesProvider);
    return CircleReplyComposer(
      controller: _draft,
      focusNode: _draftFocus,
      targetName: _target?.name,
      onClearTarget: () => setState(() => _target = null),
      quota: replies.owner == owner ? replies.effectiveQuota : null,
      now: DateTime.now(),
      busy: _busy,
      onSend: () => _send(detail, owner),
    );
  }

  Widget _content(
    BuildContext context,
    AsyncValue<CircleThreadView> thread,
    CircleThreadView? visible,
    PracticeCircleThreadNotifier notifier,
  ) {
    // 錯誤優先於「有舊資料」：連不上就要講（同 feed）。
    if (thread.hasError && !thread.isLoading) {
      return PracticeMomentsMessage(
        stateKey: PracticeCircleThreadScreen.errorKey,
        retryKey: PracticeCircleThreadScreen.retryKey,
        icon: Icons.wifi_off_rounded,
        title: '連不上，這則貼文先顯示不出來',
        message: '下拉重整，或按下面的按鈕再試一次。',
        onRetry: notifier.refresh,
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
    if (visible.notFound || detail == null) return const _ThreadNotFound();

    final post = detail.post;
    // 按讚（PR-8a）：server 開了按讚、這則也收按讚，貼文與留言才可以按。
    final likeable = detail.features.likes && post.canLike;
    // 留言（PR-8b）：server 開了留言、這則也收留言，才有「回覆」。
    final replyable = detail.features.replies && post.canReply;
    final dmProfileIds = ref.watch(practiceCircleDmProfileIdsProvider);
    final repliesState = ref.watch(practiceCircleRepliesProvider);
    final outgoing = repliesState.owner == visible.owner
        ? repliesState.forPost(post.key)
        : const <CircleOutgoingReply>[];
    final replies = ref.read(practiceCircleRepliesProvider.notifier);
    final hasAny = detail.comments.isNotEmpty ||
        detail.myBranch.isNotEmpty ||
        outgoing.isNotEmpty;
    // 相對時間的基準取一次，整屏一致。
    final now = DateTime.now();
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
          showPreview: false,
          likeable: likeable,
          onAuthorTap: () => openCircleProfile(context, post.author.id),
          onDm: circlePostShowsDm(post, dmProfileIds)
              ? () => openCircleDm(context, ref, post.author.id)
              : null,
        ),
        const PracticeMomentDivider(),
        if (!hasAny)
          _NoComments(pending: post.threadStatus == CircleThreadStatus.pending)
        else
          CircleCommentTree(
            comments: detail.comments,
            now: now,
            likeable: likeable,
            postKey: post.key,
            branch: detail.myBranch,
            outgoing: outgoing,
            actions: CircleCommentActions(
              onReply: replyable ? _replyTo : null,
              onRetry: replies.retry,
              onDiscard: replies.discard,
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
  const _ThreadNotFound();

  @override
  Widget build(BuildContext context) {
    return const PracticeMomentsMessage(
      stateKey: PracticeCircleThreadScreen.notFoundKey,
      icon: Icons.visibility_off_outlined,
      title: PracticeCircleThreadScreen.notFoundTitle,
      message: '可能已經超過 7 天，或被收起來了。',
    );
  }
}
