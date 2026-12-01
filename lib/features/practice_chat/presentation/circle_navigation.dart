// 生活圈的導覽（feed、串詳情、個人頁共用）。
//
// 鍵含 `:` 與 `#`（5.1），一律 URL encode（規格 14.1）。
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../data/providers/practice_chat_providers.dart';

/// 串詳情的路由。
String circleThreadLocation(String postKey) =>
    '/practice-moments/thread?key=${Uri.encodeQueryComponent(postKey)}';

/// 個人頁的路由。
String circleProfileLocation(String authorId) =>
    '/practice-moments/profile?id=${Uri.encodeQueryComponent(authorId)}';

void openCircleThread(BuildContext context, String postKey) {
  context.push(circleThreadLocation(postKey));
}

void openCircleProfile(BuildContext context, String authorId) {
  context.push(circleProfileLocation(authorId));
}

/// 私訊她：跟圖鑑點已抽到的卡一樣進練習聊天（D15：就是一場正常練習）。這一版不帶貼文
/// 引用（`features.dmQuote` 還是 false，引用在 PR-9）。聊完回來場次可能少了一場，跟圖鑑
/// 一樣重新查。
void openCircleDm(BuildContext context, WidgetRef ref, String profileId) {
  final encoded = Uri.encodeQueryComponent(profileId);
  context.push('/practice-chat?profileId=$encoded').then((_) {
    if (context.mounted) ref.invalidate(practiceFreeTrialStatusProvider);
  });
}
