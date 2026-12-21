// 生活圈的導覽（feed、串詳情、個人頁、活動頁、「已靜音」頁共用）。
//
// 鍵含 `:` 與 `#`（5.1），一律 URL encode（規格 14.1）。
import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../data/providers/practice_chat_providers.dart';
import '../data/providers/practice_circle_activity_unread_provider.dart';
import '../data/services/practice_chat_api_service.dart'
    show PracticeTrialBlock;
import '../domain/entities/practice_chat_quote.dart';
import '../domain/entities/practice_circle_feed.dart';
import 'widgets/practice_trial_used_up_sheet.dart';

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

/// 練習聊天的路由。從她的貼文按 ✈︎ 進來的多帶 `quote`（那則貼文的鍵，規格 9.2 第 1 點）。
String practiceChatLocation(String profileId, {String? quoteKey}) {
  final query = [
    'profileId=${Uri.encodeQueryComponent(profileId)}',
    if (quoteKey != null && quoteKey.isNotEmpty)
      'quote=${Uri.encodeQueryComponent(quoteKey)}',
  ];
  return '/practice-chat?${query.join('&')}';
}

/// `/practice-chat` 帶的引用（PR-9c）。貼文本身走 GoRouter 的 extra（只活在記憶體，9.2 第 2
/// 點），網址只帶鍵；兩邊對得上、而且是這位她的貼文才用。只有鍵（例如路由重建後 extra 不見了）
/// 就照舊進聊天、不帶引用。
PracticeChatQuote? practiceChatQuoteFromRoute({
  required String? profileId,
  required String? quoteKey,
  required Object? extra,
}) {
  if (profileId == null || quoteKey == null) return null;
  if (extra is! PracticeChatQuote) return null;
  if (extra.postKey != quoteKey || extra.profileId != profileId) return null;
  if (herProfileIdOfPostKey(quoteKey) != profileId) return null;
  return extra;
}

/// ✈︎ 帶引用的這條路正在查場次：連點只算一次。
bool _circleDmOpening = false;

/// 私訊她：跟圖鑑點已抽到的卡一樣進練習聊天（D15：就是一場正常練習）。聊完回來場次可能少了
/// 一場，跟圖鑑一樣重新查。
///
/// 從她的貼文按 ✈︎（[post]）而且伺服器開著私訊引用（[dmQuote]：共用的那一份，最新送出的那次
/// 讀取的 `features.dmQuote`）時，帶著那則貼文進去（規格 9.2，PR-9c），而且按下去當下先看免費
/// 試玩：用完了、跟她也沒有能接回的那一場時，跳用完的說明、不進聊天。查不到或查太久就照舊進去
/// （伺服器才是真的擋）。個人頁頁首的「私訊她」沒有貼文、引用關著時的 ✈︎，都照舊直接進去。等場次
/// 的時候收到私訊引用關了（共用的那一份不再是開著），也照舊直接進去，不跳說明、不帶那則（#173
/// 主審第 1 輪 P2）。
///
/// [owner] 是畫面上那份資料是哪個帳號讀的（#243）：按下去之後、畫面重畫之前，或等場次的期間換了帳號
/// （她與那則貼文是上一個帳號的），就不進聊天、不跳說明。引用記著它，聊天頁接手時再核對一次。
Future<void> openCircleDm(
  BuildContext context,
  WidgetRef ref,
  String profileId, {
  required String? owner,
  CirclePost? post,
  bool dmQuote = false,
}) async {
  if (!practiceStillSignedInAs(ref, owner)) return;
  final candidate = dmQuote && post != null
      ? PracticeChatQuote.fromCirclePost(post, owner: owner)
      : null;
  var quote = candidate?.profileId == profileId ? candidate : null;
  if (quote != null) {
    if (_circleDmOpening) return;
    _circleDmOpening = true;
    final PracticeTrialBlock block;
    try {
      block = _hasOpenPracticeSessionWith(ref, profileId)
          ? PracticeTrialBlock.none
          : await practiceTrialBlockNow(ref);
    } finally {
      _circleDmOpening = false;
    }
    if (!context.mounted) return;
    // 等場次的時候他可能已經離開這一頁（例如點了別的地方）：不替他跳頁。
    if (ModalRoute.of(context)?.isCurrent == false) return;
    // 等場次的時候換了帳號：不替新帳號跳說明、也不進聊天（#243）。
    if (!practiceStillSignedInAs(ref, owner)) return;
    if (!_circleDmQuoteOn(ref)) {
      // 等的時候收到私訊引用關了（例如翻到的下一頁說的）：照一般進去（#173 主審第 1 輪 P2）。
      quote = null;
    } else if (block != PracticeTrialBlock.none) {
      await showPracticeTrialUsedUpSheet(context, block: block);
      return;
    }
  }
  final location = practiceChatLocation(profileId, quoteKey: quote?.postKey);
  unawaited(
    context.push(location, extra: quote).then((_) {
      if (context.mounted) ref.invalidate(practiceFreeTrialStatusProvider);
    }),
  );
}

/// 私訊引用現在還開著（共用的那一份：最新送出的那次動態或串詳情讀取說的；換了帳號會變回不知道）。
/// 讀不到當作沒開。
bool _circleDmQuoteOn(WidgetRef ref) {
  try {
    return ref.read(practiceCircleActivityUnreadProvider).dmQuote == true;
  } catch (_) {
    return false;
  }
}

/// 跟她還有沒聊完的一場（有送出過、還開著）：接回那場不算新的一場（9.2 第 5 點），不先擋。
/// 讀不到就當作沒有，照常查場次。
bool _hasOpenPracticeSessionWith(WidgetRef ref, String profileId) {
  try {
    return ref.read(practiceSessionRepositoryProvider).recentSessions().any(
          (session) =>
              session.profileId == profileId &&
              session.isOpen &&
              session.messages.isNotEmpty,
        );
  } catch (_) {
    return false;
  }
}
