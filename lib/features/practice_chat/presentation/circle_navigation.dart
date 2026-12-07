// 生活圈的導覽（feed、串詳情、個人頁、活動頁、「已靜音」頁共用）。
//
// 鍵含 `:` 與 `#`（5.1），一律 URL encode（規格 14.1）。
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../data/providers/practice_chat_providers.dart';

/// 活動頁的路由（PR-8c）。
const String circleActivityLocation = '/practice-moments/activity';

/// 「已靜音」頁的路由（PR-8d）。
const String circleMutedLocation = '/practice-moments/muted';

/// 串詳情的路由。從活動頁點進來的帶 [focus]（要捲到的那一則）與 `from=activity`
/// （[fromActivity]：那一串看不到時換成活動頁的字），PR-8c。
String circleThreadLocation(
  String postKey, {
  String? focus,
  bool fromActivity = false,
}) {
  final query = [
    'key=${Uri.encodeQueryComponent(postKey)}',
    if (focus != null && focus.isNotEmpty)
      'focus=${Uri.encodeQueryComponent(focus)}',
    if (fromActivity) 'from=activity',
  ];
  return '/practice-moments/thread?${query.join('&')}';
}

/// 個人頁的路由。
String circleProfileLocation(String authorId) =>
    '/practice-moments/profile?id=${Uri.encodeQueryComponent(authorId)}';

void openCircleThread(
  BuildContext context,
  String postKey, {
  String? focus,
  bool fromActivity = false,
}) {
  context.push(
    circleThreadLocation(postKey, focus: focus, fromActivity: fromActivity),
  );
}

void openCircleActivity(BuildContext context) {
  context.push(circleActivityLocation);
}

void openCircleMuted(BuildContext context) {
  context.push(circleMutedLocation);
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
