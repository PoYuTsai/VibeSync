// 生活圈的「⋯」選單（PR-8d；規格 8.5 末的 PR-7d 定案「PR-8 要照做的」）：回報與靜音。
//
// - server 開了回報與靜音才出現：動態與串詳情看 `features.reports`，個人頁看卡片有沒有帶
//   `muted`（只有那個旗標開著才帶）。
// - 貼文：回報這則貼文、靜音作者、不想看這個話題（有話題的才有；她的貼文沒有話題）。
// - 留言與 AI 給你的回覆（串詳情）：回報這則、靜音作者。
// - 個人頁：回報這個帳號、靜音或取消靜音。
// - 回報先選原因（修訂二十二的五個）；選「頭像像真實人物」時回報帳號本身（頭像是帳號的，
//   規格 8.5 末的 PR-7d 定案）。
// - 靜音先確認一次（Bruce 選定）；取消靜音不用確認。結果在畫面下方跳一句。
//
// 選單從畫面那一層打開（[WidgetRef] 與 [BuildContext] 都是畫面的）：靜音之後那一則會從列表
// 拿掉，提示用一開始拿到的 [ScaffoldMessengerState]，送出用一開始拿到的 notifier。
//
// 換帳號（#243）：對象帶著畫面上那份資料是哪個帳號讀的（[CircleModerationSubject.owner]）。打開之前、
// 選單與原因、確認窗回來之後都核對現在登入的還是他，換了就停在那裡、不送也不提示；送出時 notifier 再核對一次。
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../shared/widgets/brand/app_sheet.dart';
import '../../data/providers/practice_chat_providers.dart';
import '../../data/providers/practice_circle_moderation_provider.dart';
import '../../domain/entities/practice_circle_feed.dart';

/// 回報的對象是哪一種：選單上的字不一樣。
enum CircleReportTargetKind {
  post('回報這則貼文'),
  comment('回報這則留言'),

  /// 你的分支裡 AI 給你的回覆（`u:{uuid}`）。
  reply('回報這則回覆'),

  /// 帳號本身（個人頁）。
  account('回報這個帳號');

  const CircleReportTargetKind(this.label);

  final String label;
}

/// 「⋯」選單的對象。
class CircleModerationSubject {
  const CircleModerationSubject({
    required this.author,
    required this.kind,
    required this.owner,
    this.targetKey,
    this.topicCode,
    this.topicLabel,
    this.serverMuted = false,
  });

  /// 貼文、留言或回覆的作者；個人頁是那個帳號。
  final CircleAuthor author;
  final CircleReportTargetKind kind;

  /// 畫面上這份資料是哪個帳號讀的（畫面那一份的 owner）：現在登入的不是他就不往下做（#243）。
  final String? owner;

  /// 要回報的那一則的鍵：貼文鍵、全域留言鍵或 `u:{uuid}`；帳號本身是 null（用 [author] 的 id）。
  final String? targetKey;

  /// 貼文的話題（領域代碼與話題名）：兩個都有才有「不想看」。
  final String? topicCode;
  final String? topicLabel;

  /// server 說這個帳號被你靜音了沒（個人頁的 `muted`）；其他地方 server 已經拿掉了，是 false。
  final bool serverMuted;

  /// 選了 [reason] 時送給 server 的鍵：「頭像像真實人物」一律回報帳號本身。
  String reportKeyFor(CircleReportReason reason) {
    final key = targetKey;
    if (key == null || reason == CircleReportReason.avatarRealPerson) {
      return author.id;
    }
    return key;
  }
}

/// 「⋯」按鈕：點得到的範圍是 44×44（iOS 建議的最小值，預審 P3）。貼文作者那一行跟著高到 44；
/// 留言的「⋯」放在名字那一行旁邊的另一欄，不影響行高。
class CircleMoreButton extends StatelessWidget {
  const CircleMoreButton({super.key, required this.onPressed});

  /// 螢幕閱讀器念的字（也是長按的提示）。
  static const label = '回報或靜音';

  /// null＝按了不打開選單（「她們的動態」載入優化 PR-10b 先停用時，#238 主審第 1 輪 P1）。
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return IconButton(
      onPressed: onPressed,
      tooltip: label,
      icon: Icon(
        Icons.more_horiz_rounded,
        size: 20,
        color: AppColors.onBackgroundSecondary.withValues(alpha: 0.78),
      ),
      padding: EdgeInsets.zero,
      style: IconButton.styleFrom(
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      ),
      constraints: const BoxConstraints.tightFor(
        width: kCircleMoreButtonSize,
        height: kCircleMoreButtonSize,
      ),
    );
  }
}

/// 「⋯」按鈕的寬與高。
const double kCircleMoreButtonSize = 44;

/// 確認窗的內文：之後去哪裡取消（入口在動態右上角的「⋯」）。
const String kCircleMuteUndoHint = '想再看到的時候，到動態右上角「⋯」的「已靜音」取消。';

/// 靜音帳號的確認窗內文。她只管生活圈的顯示，私訊照常（Bruce 選定）。
String circleMuteAuthorMessage(CircleAuthor author) => author.isHer
    ? '生活圈不會再出現她的貼文和留言，私訊不受影響。$kCircleMuteUndoHint'
    : '生活圈不會再出現這個帳號的貼文和留言。$kCircleMuteUndoHint';

/// 靜音話題的確認窗內文（話題靜音只管動態）。
const String kCircleMuteTopicMessage = '動態不會再出現這個話題的貼文。$kCircleMuteUndoHint';

/// 打開「⋯」選單。[ref] 與 [context] 要是畫面那一層的（列表項目靜音後會卸下）。
Future<void> showCircleModerationMenu(
  BuildContext context,
  WidgetRef ref,
  CircleModerationSubject subject,
) async {
  // 按下去之後、畫面重畫之前換了帳號：不打開（#243）。
  if (!practiceStillSignedInAs(ref, subject.owner)) return;
  final author = subject.author;
  final authorTarget = CircleMuteTarget.author(author.id);
  final topicCode = subject.topicCode;
  final topicLabel = subject.topicLabel;
  final topicTarget = topicCode != null && topicLabel != null
      ? CircleMuteTarget.topic(topicCode)
      : null;
  final action = await showAppSheet<_MenuAction>(
    context: context,
    backgroundColor: AppColors.brandInk,
    showDragHandle: true,
    // 字放大或小螢幕時整份放不下：可以捲、上緣不蓋到狀態列（預審 P2）。
    isScrollControlled: true,
    useSafeArea: true,
    // 開著的期間照最新的狀態畫：送出中的那一項送完就能再按（預審 P3）。
    builder: (sheetContext) => Consumer(
      builder: (_, ref, __) {
        final moderation = ref.watch(practiceCircleModerationProvider);
        final authorMuted =
            moderation.authorMuted(author.id, server: subject.serverMuted);
        return _MenuBody(
          key: const ValueKey('circle-moderation-menu'),
          children: [
            _SheetItem(
              key: const ValueKey('circle-moderation-report'),
              icon: Icons.flag_outlined,
              label: subject.kind.label,
              onTap: () => Navigator.of(sheetContext).pop(_MenuAction.report),
            ),
            _SheetItem(
              key: ValueKey(
                authorMuted
                    ? 'circle-moderation-unmute'
                    : 'circle-moderation-mute',
              ),
              icon: authorMuted
                  ? Icons.volume_up_outlined
                  : Icons.volume_off_outlined,
              label: authorMuted
                  ? '取消靜音${author.displayName}'
                  : '靜音${author.displayName}',
              onTap: moderation.isPending(authorTarget)
                  ? null
                  : () => Navigator.of(sheetContext).pop(
                        authorMuted ? _MenuAction.unmute : _MenuAction.mute,
                      ),
            ),
            if (topicTarget != null &&
                !moderation.topicMuted(topicTarget.value))
              _SheetItem(
                key: const ValueKey('circle-moderation-mute-topic'),
                icon: Icons.visibility_off_outlined,
                label: '不想看「$topicLabel」',
                onTap: moderation.isPending(topicTarget)
                    ? null
                    : () => Navigator.of(sheetContext)
                        .pop(_MenuAction.muteTopic),
              ),
          ],
        );
      },
    ),
  );
  // 選單開著的期間換了帳號：選了什麼都不做（#243）。
  if (action == null ||
      !context.mounted ||
      !practiceStillSignedInAs(ref, subject.owner)) {
    return;
  }
  switch (action) {
    case _MenuAction.report:
      await _report(context, ref, subject);
    case _MenuAction.mute:
      await _mute(
        context,
        ref,
        authorTarget,
        owner: subject.owner,
        title: '靜音${author.displayName}？',
        message: circleMuteAuthorMessage(author),
      );
    case _MenuAction.unmute:
      await circleSetMuted(
        context,
        ref,
        authorTarget,
        muted: false,
        owner: subject.owner,
      );
    case _MenuAction.muteTopic:
      await _mute(
        context,
        ref,
        topicTarget!,
        owner: subject.owner,
        title: '不想看「$topicLabel」？',
        message: kCircleMuteTopicMessage,
      );
  }
}

enum _MenuAction { report, mute, unmute, muteTopic }

Future<void> _report(
  BuildContext context,
  WidgetRef ref,
  CircleModerationSubject subject,
) async {
  final reason = await showAppSheet<CircleReportReason>(
    context: context,
    backgroundColor: AppColors.brandInk,
    showDragHandle: true,
    // 五個原因在 iPhone SE 或字放大時放不下：可以捲，「其他」一定點得到（預審 P2）。
    isScrollControlled: true,
    useSafeArea: true,
    builder: (sheetContext) => _MenuBody(
      key: const ValueKey('circle-report-reasons'),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 4),
          child: Text(
            subject.kind.label,
            style: AppTypography.titleMedium.copyWith(
              color: Colors.white,
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 8),
          child: Text(
            '選一個原因',
            style: AppTypography.bodySmall.copyWith(
              color: AppColors.onBackgroundSecondary.withValues(alpha: 0.78),
            ),
          ),
        ),
        for (final reason in CircleReportReason.values)
          _SheetItem(
            key: ValueKey('circle-report-reason-${reason.wireName}'),
            label: reason.label,
            onTap: () => Navigator.of(sheetContext).pop(reason),
          ),
      ],
    ),
  );
  // 選原因的期間換了帳號：不送（#243）。
  if (reason == null ||
      !context.mounted ||
      !practiceStillSignedInAs(ref, subject.owner)) {
    return;
  }
  final messenger = ScaffoldMessenger.maybeOf(context);
  final notifier = ref.read(practiceCircleModerationProvider.notifier);
  final feedback = await notifier.report(
    targetKey: subject.reportKeyFor(reason),
    reason: reason,
    owner: subject.owner,
  );
  if (feedback == null || messenger == null) return;
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(feedback.message)));
}

/// 靜音前先確認一次（Bruce 選定），確認了才送。[owner] 同 [CircleModerationSubject.owner]。
Future<void> _mute(
  BuildContext context,
  WidgetRef ref,
  CircleMuteTarget target, {
  required String? owner,
  required String title,
  required String message,
}) async {
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (dialogContext) => AlertDialog(
      key: const ValueKey('circle-mute-confirm'),
      backgroundColor: AppColors.brandSurface,
      title: Text(
        title,
        style: AppTypography.titleMedium.copyWith(
          color: AppColors.onBackgroundPrimary,
          fontWeight: FontWeight.w800,
        ),
      ),
      content: Text(
        message,
        style: AppTypography.bodyMedium.copyWith(
          color: AppColors.onBackgroundSecondary,
          height: 1.5,
        ),
      ),
      actions: [
        TextButton(
          key: const ValueKey('circle-mute-cancel'),
          onPressed: () => Navigator.of(dialogContext).pop(false),
          style: TextButton.styleFrom(
            foregroundColor: AppColors.onBackgroundSecondary,
          ),
          child: const Text('取消'),
        ),
        FilledButton(
          key: const ValueKey('circle-mute-ok'),
          onPressed:
              AppHaptics.onPress(() => Navigator.of(dialogContext).pop(true)),
          style: FilledButton.styleFrom(
            backgroundColor: AppColors.ctaStart,
            foregroundColor: AppColors.onCta,
          ),
          child: const Text('靜音'),
        ),
      ],
    ),
  );
  // 確認窗開著的期間換了帳號：按了「靜音」也不送（#243）。
  if (confirmed != true ||
      !context.mounted ||
      !practiceStillSignedInAs(ref, owner)) {
    return;
  }
  await circleSetMuted(context, ref, target, muted: true, owner: owner);
}

/// 送出靜音或取消靜音，結果在畫面下方跳一句。個人頁的「取消靜音」按鈕也走這裡。[owner] 是畫面上
/// 這份資料是哪個帳號讀的：現在登入的不是他就不送、不提示（[PracticeCircleModerationNotifier.setMuted]，#243）。
Future<void> circleSetMuted(
  BuildContext context,
  WidgetRef ref,
  CircleMuteTarget target, {
  required bool muted,
  required String? owner,
}) async {
  final messenger = ScaffoldMessenger.maybeOf(context);
  final notifier = ref.read(practiceCircleModerationProvider.notifier);
  final feedback = await notifier.setMuted(target, muted: muted, owner: owner);
  if (feedback == null || messenger == null) return;
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(feedback.message)));
}

/// 底部選單的內容：放不下時可以捲（小螢幕或字放大，預審 P2），底下留一點空。
class _MenuBody extends StatelessWidget {
  const _MenuBody({super.key, required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [...children, const SizedBox(height: 8)],
        ),
      ),
    );
  }
}

/// 底部選單的一列。[onTap] 是 null 時停用（同一個對象還在送）。
class _SheetItem extends StatelessWidget {
  const _SheetItem({
    super.key,
    this.icon,
    required this.label,
    required this.onTap,
  });

  final IconData? icon;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final color = onTap == null
        ? AppColors.onBackgroundSecondary.withValues(alpha: 0.45)
        : Colors.white;
    final icon = this.icon;
    return ListTile(
      enabled: onTap != null,
      onTap: onTap,
      contentPadding: const EdgeInsets.symmetric(horizontal: 24),
      leading: icon == null ? null : Icon(icon, color: color, size: 22),
      title: Text(
        label,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: AppTypography.bodyLarge.copyWith(color: color),
      ),
    );
  }
}
