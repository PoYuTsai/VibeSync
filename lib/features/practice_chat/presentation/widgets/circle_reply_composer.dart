// 串詳情底部的回覆框（規格 14.2 的 CircleReplyComposer，PR-8b）。
//
// - 上限 140 字（照字元數，emoji 算一個，同 server）；快到上限才顯示字數。
// - 輸入框的灰字寫「只有你看得到」（Bruce 2026-12-05 選定，就近提醒；同意框另外問）。
// - 回某一則時，上方顯示「回覆 @名字」，按 ✕ 改回回貼文。
// - 今天剩 2 則以下時，上方小字「今天還能留 N 則」（Bruce 2026-12-05 選定）；用完時整個換成
//   D8 的字，不跳付費牆、不放升級入口。
// - 送出中、沒送出、重試都在串裡那一則上（樂觀插入），回覆框按下送出就清空。
import 'package:flutter/material.dart';

import '../../../../core/services/app_haptics.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../domain/entities/practice_circle_feed.dart';

/// 額度用完時的字（D8、11.4）。
const String kCircleReplyCappedText = '今天的回覆次數用完了，明天 00:00 重置';

/// 輸入框的灰字。
const String kCircleReplyHint = '寫留言，只有你看得到';

/// 這則貼文不收留言時（超過 7 天、作者被你靜音）回覆框的位置顯示的字。
const String kCircleReplyClosedText = '這則貼文不能再留言了';

/// 剩幾則以下時提醒。
const int kCircleReplyRemainingHintAt = 2;

/// 字數到多少才顯示「n/140」。
const int kCircleReplyCounterFrom = 120;

class CircleReplyComposer extends StatelessWidget {
  const CircleReplyComposer({
    super.key,
    required this.controller,
    required this.focusNode,
    required this.targetName,
    required this.onClearTarget,
    required this.quota,
    required this.now,
    required this.onSend,
    this.busy = false,
  });

  static const fieldKey = ValueKey('circle-reply-field');
  static const sendKey = ValueKey('circle-reply-send');
  static const cappedKey = ValueKey('circle-reply-capped');
  static const remainingKey = ValueKey('circle-reply-remaining');
  static const counterKey = ValueKey('circle-reply-counter');
  static const targetKey = ValueKey('circle-reply-target');
  static const clearTargetKey = ValueKey('circle-reply-target-clear');

  final TextEditingController controller;
  final FocusNode focusNode;

  /// 回的是哪一則的作者；null＝回貼文本身。
  final String? targetName;
  final VoidCallback onClearTarget;

  /// 今天的額度（路上的已經算進去）；null＝不知道，照常讓使用者送。過了重置時刻的也當成
  /// 不知道（[CircleReplyQuota.expiredAt]）。
  final CircleReplyQuota? quota;
  final DateTime now;

  /// 按下送出（內文由呼叫端再檢查一次、問同意、送出）。
  final VoidCallback onSend;

  /// 正在問同意或準備送出：送出鈕先不能按。
  final bool busy;

  @override
  Widget build(BuildContext context) {
    // 過了重置時刻的是前一天的則數：不顯示用完，也不顯示剩幾則（預審 P3）。
    final current = quota;
    final known = current == null || current.expiredAt(now) ? null : current;
    if (known != null && known.exhaustedAt(now)) {
      return const _ComposerBar(
        child: Padding(
          key: cappedKey,
          padding: EdgeInsets.symmetric(vertical: 14),
          child: _BarText(kCircleReplyCappedText),
        ),
      );
    }
    final remaining = known?.remaining;
    final target = targetName;
    return _ComposerBar(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (target != null)
            Row(
              key: targetKey,
              children: [
                Expanded(
                  child: Text(
                    '回覆 @$target',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.caption.copyWith(
                      color: AppColors.onBackgroundSecondary,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                IconButton(
                  key: clearTargetKey,
                  tooltip: '改回留言給貼文',
                  visualDensity: VisualDensity.compact,
                  iconSize: 16,
                  color: AppColors.onBackgroundSecondary,
                  onPressed: onClearTarget,
                  icon: const Icon(Icons.close_rounded),
                ),
              ],
            ),
          if (remaining != null && remaining <= kCircleReplyRemainingHintAt)
            Padding(
              key: remainingKey,
              padding: const EdgeInsets.only(bottom: 6),
              child: Text(
                '今天還能留 $remaining 則',
                style: AppTypography.caption.copyWith(
                  color: AppColors.onBackgroundSecondary.withValues(alpha: 0.85),
                ),
              ),
            ),
          ValueListenableBuilder<TextEditingValue>(
            valueListenable: controller,
            builder: (context, value, _) {
              final length = circleReplyLength(value.text);
              final sendable = !busy && circleReplyText(value.text) != null;
              return Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    child: TextField(
                      key: fieldKey,
                      controller: controller,
                      focusNode: focusNode,
                      minLines: 1,
                      maxLines: 4,
                      keyboardType: TextInputType.multiline,
                      textInputAction: TextInputAction.newline,
                      style: AppTypography.bodyMedium.copyWith(
                        color: AppColors.onBackgroundPrimary,
                      ),
                      decoration: InputDecoration(
                        hintText: kCircleReplyHint,
                        hintStyle: AppTypography.bodyMedium.copyWith(
                          color: AppColors.onBackgroundSecondary
                              .withValues(alpha: 0.55),
                        ),
                        isDense: true,
                        filled: true,
                        fillColor: Colors.white.withValues(alpha: 0.06),
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 10,
                        ),
                        border: OutlineInputBorder(
                          // 同練習室聊天的輸入框（DESIGN.md 的圓角尺度）。
                          borderRadius: BorderRadius.circular(24),
                          borderSide: BorderSide.none,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (length >= kCircleReplyCounterFrom)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 2),
                          child: Text(
                            '$length/$kCircleReplyMaxChars',
                            key: counterKey,
                            style: AppTypography.caption.copyWith(
                              color: length > kCircleReplyMaxChars
                                  ? AppColors.error
                                  : AppColors.onBackgroundSecondary
                                      .withValues(alpha: 0.72),
                            ),
                          ),
                        ),
                      IconButton(
                        key: sendKey,
                        tooltip: '送出',
                        onPressed: sendable ? AppHaptics.onPress(onSend) : null,
                        color: AppColors.ctaStart,
                        disabledColor: AppColors.onBackgroundSecondary
                            .withValues(alpha: 0.35),
                        icon: const Icon(Icons.send_rounded),
                      ),
                    ],
                  ),
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}

/// 這則貼文不收留言時，回覆框的位置改成一行字。
class CircleReplyClosedBar extends StatelessWidget {
  const CircleReplyClosedBar({super.key});

  static const barKey = ValueKey('circle-reply-closed');

  @override
  Widget build(BuildContext context) {
    return const _ComposerBar(
      child: Padding(
        key: barKey,
        padding: EdgeInsets.symmetric(vertical: 14),
        child: _BarText(kCircleReplyClosedText),
      ),
    );
  }
}

/// 回覆框的底：深色、上緣一條細線，跟列表分開。
class _ComposerBar extends StatelessWidget {
  const _ComposerBar({required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: AppColors.brandInk.withValues(alpha: 0.92),
        border: Border(
          top: BorderSide(color: Colors.white.withValues(alpha: 0.08)),
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
        child: child,
      ),
    );
  }
}

class _BarText extends StatelessWidget {
  const _BarText(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return Text(
      text,
      textAlign: TextAlign.center,
      style: AppTypography.bodySmall.copyWith(
        color: AppColors.onBackgroundSecondary.withValues(alpha: 0.85),
      ),
    );
  }
}
